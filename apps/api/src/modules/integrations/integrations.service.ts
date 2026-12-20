import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { randomBytes } from 'crypto';
import { Integration } from './integration.entity';
import axios from 'axios';
import { CryptoService } from '../../common/crypto.service';

// Deny-by-default: any credential-looking key is encrypted (this also covers keys added later, e.g.
// WooCommerce consumerKey/consumerSecret). Identifiers we query on or must read in clear are excluded.
const PUBLIC_CONFIG_KEYS = new Set(['phoneNumberId', 'wabaId', 'adminEmail', 'adminPhone', 'fromEmail', 'fromName', 'shopDomain', 'publishableKey', 'publicKey', 'siteKey']);
const isSensitiveKey = (key: string): boolean =>
  !PUBLIC_CONFIG_KEYS.has(key) && /(secret|token|password|passphrase|credential|key)$/i.test(key);
const MASKED_VALUE = '********';

@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);

  constructor(
    @InjectRepository(Integration)
    private readonly repo: Repository<Integration>,
    private readonly crypto: CryptoService,
    private readonly config: ConfigService,
  ) {}

  private get graphVersion(): string {
    return this.config.get<string>('META_GRAPH_VERSION', 'v21.0');
  }

  private encryptConfig(config: Record<string, any>): Record<string, any> {
    if (!config || typeof config !== 'object') return config;
    const encrypted: Record<string, any> = {};
    for (const [key, value] of Object.entries(config)) {
      if (isSensitiveKey(key) && typeof value === 'string') {
        encrypted[key] = this.crypto.isEncrypted(value) || value === MASKED_VALUE ? value : this.crypto.encrypt(value);
      } else if (typeof value === 'object' && value !== null) {
        encrypted[key] = this.encryptConfig(value);
      } else {
        encrypted[key] = value;
      }
    }
    return encrypted;
  }

  private decryptConfig(config: Record<string, any>): Record<string, any> {
    if (!config || typeof config !== 'object') return config;
    const decrypted: Record<string, any> = {};
    for (const [key, value] of Object.entries(config)) {
      if (isSensitiveKey(key) && typeof value === 'string' && this.crypto.isEncrypted(value)) {
        try {
          decrypted[key] = this.crypto.decrypt(value);
        } catch {
          this.logger.warn(`Failed to decrypt config key "${key}" — keeping ciphertext untouched`);
          decrypted[key] = value;
        }
      } else if (typeof value === 'object' && value !== null) {
        decrypted[key] = this.decryptConfig(value);
      } else {
        decrypted[key] = value;
      }
    }
    return decrypted;
  }

  private withDecryptedConfig(integration: Integration | null): Integration | null {
    if (!integration) return null;
    if (integration.config) {
      integration.config = this.decryptConfig(integration.config);
    }
    return integration;
  }

  private maskConfig(config: Record<string, any>): Record<string, any> {
    if (!config || typeof config !== 'object') return config;
    const masked: Record<string, any> = {};
    for (const [key, value] of Object.entries(config)) {
      if (isSensitiveKey(key) && typeof value === 'string' && value) {
        masked[key] = MASKED_VALUE;
      } else if (typeof value === 'object' && value !== null) {
        masked[key] = this.maskConfig(value);
      } else {
        masked[key] = value;
      }
    }
    return masked;
  }

  private withMaskedConfig(integration: Integration | null): Integration | null {
    if (!integration) return null;
    return { ...integration, config: this.maskConfig(integration.config) } as Integration;
  }

  async findAll(tenantId: string): Promise<Integration[]> {
    const results = await this.repo.find({ where: { tenantId } });
    return results.map((i) => this.withMaskedConfig(i) as Integration);
  }

  async findDecrypted(tenantId: string, type: string): Promise<Integration | null> {
    return this.findByType(tenantId, type);
  }

  async findByType(tenantId: string, type: string): Promise<Integration | null> {
    const result = await this.repo.findOne({ where: { tenantId, type } });
    return this.withDecryptedConfig(result);
  }

  // Centralized webhook routing: a Meta app-level webhook carries messages for
  // every subscribed WABA — resolve the tenant by the payload's phone_number_id.
  async findWhatsAppByPhoneNumberId(phoneNumberId: string): Promise<Integration | null> {
    if (!phoneNumberId) return null;
    const row = await this.repo
      .createQueryBuilder('i')
      .where(`i.type = 'whatsapp'`)
      .andWhere(`i.enabled = true`)
      .andWhere(`i.config->>'phoneNumberId' = :pid`, { pid: String(phoneNumberId) })
      .getOne();
    return this.withDecryptedConfig(row);
  }

  // Subscribe a WABA to this app so Meta pushes its webhooks to the app-level
  // callback URL — removes any per-tenant webhook configuration for the client.
  async subscribeWabaToApp(wabaId: string, accessToken: string): Promise<boolean> {
    try {
      await axios.post(
        `https://graph.facebook.com/${this.graphVersion}/${wabaId}/subscribed_apps`,
        {},
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      this.logger.log(`WABA ${wabaId} subscribed to app webhooks`);
      return true;
    } catch (err: any) {
      this.logger.error(`subscribed_apps failed for WABA ${wabaId}: ${err?.response?.data?.error?.message || err?.message}`);
      return false;
    }
  }

  private stripMaskedConfig(config: Record<string, any>): Record<string, any> {
    if (!config || typeof config !== 'object') return config;
    const cleaned: Record<string, any> = {};
    for (const [key, value] of Object.entries(config)) {
      if (isSensitiveKey(key) && value === MASKED_VALUE) {
        continue; // client sent back the masked placeholder — keep the stored secret
      }
      cleaned[key] = typeof value === 'object' && value !== null ? this.stripMaskedConfig(value) : value;
    }
    return cleaned;
  }

  async upsert(tenantId: string, type: string, config: Record<string, any>): Promise<Integration> {
    const cleaned = this.stripMaskedConfig(config);
    const existing = await this.findByType(tenantId, type);
    if (existing) {
      existing.config = this.encryptConfig({ ...existing.config, ...cleaned });
      existing.enabled = true;
      return this.repo.save(existing);
    }
    const integration = this.repo.create({ tenantId, type, config: this.encryptConfig(cleaned), enabled: true });
    return this.repo.save(integration);
  }

  // Embedded Signup: exchange the OAuth `code` returned by Meta's hosted
  // flow for a permanent-scoped access token, then store the WhatsApp
  // integration for this tenant. The Meta app's own secret lives in env
  // (META_APP_SECRET) — the webhook signature check already falls back to it.
  async completeWhatsAppEmbeddedSignup(
    tenantId: string,
    params: { code: string; phoneNumberId?: string; wabaId?: string },
  ): Promise<Integration> {
    const appId = this.config.get<string>('META_APP_ID');
    const appSecret = this.config.get<string>('META_APP_SECRET');
    if (!appId || !appSecret) {
      throw new BadRequestException('META_APP_ID / META_APP_SECRET are not configured on the API');
    }

    const { data } = await axios.get(`https://graph.facebook.com/${this.graphVersion}/oauth/access_token`, {
      params: { client_id: appId, client_secret: appSecret, code: params.code },
    });
    const accessToken = data?.access_token;
    if (!accessToken) {
      throw new BadRequestException('Meta did not return an access token');
    }

    const config: Record<string, any> = {
      accessToken,
      verifyToken: `stiamond-wa-${randomBytes(12).toString('hex')}`,
    };
    if (params.phoneNumberId) config.phoneNumberId = params.phoneNumberId;
    if (params.wabaId) config.wabaId = params.wabaId;

    const integration = await this.upsert(tenantId, 'whatsapp', config);

    // Auto-subscribe the WABA to this app's webhooks so the client has zero
    // Meta-console configuration to do after the onboarding flow.
    if (params.wabaId) {
      const subscribed = await this.subscribeWabaToApp(params.wabaId, accessToken);
      if (subscribed) {
        await this.upsert(tenantId, 'whatsapp', { wabaSubscribed: true });
      }
    }

    this.logger.log(`WhatsApp embedded signup completed for tenant ${tenantId} (phoneNumberId=${params.phoneNumberId ?? 'unset'})`);
    return this.withMaskedConfig(integration) as Integration;
  }

  async toggle(tenantId: string, type: string, enabled: boolean): Promise<Integration> {
    // Update only the flag: saving the decrypted entity would write secrets back in plaintext.
    const result = await this.repo.update({ tenantId, type }, { enabled });
    if (!result.affected) throw new NotFoundException(`${type} integration not found`);
    const integration = await this.findByType(tenantId, type);
    return this.withMaskedConfig(integration as Integration) as Integration;
  }

  async remove(tenantId: string, type: string): Promise<void> {
    await this.repo.delete({ tenantId, type });
  }

  async createStripePaymentLink(tenantId: string, productId: string, productName: string, amount: number, currency: string = 'eur'): Promise<{ url: string; id: string }> {
    const integration = await this.findByType(tenantId, 'stripe');
    if (!integration?.enabled || !integration.config.secretKey) {
      throw new Error('Stripe not configured');
    }

    try {
      const response = await axios.post(
        'https://api.stripe.com/v1/payment_links',
        new URLSearchParams({
          'line_items[0][price_data][currency]': currency,
          'line_items[0][price_data][product_data][name]': productName,
          'line_items[0][price_data][unit_amount]': Math.round(amount * 100).toString(),
          'line_items[0][quantity]': '1',
        }),
        {
          headers: {
            'Authorization': `Bearer ${integration.config.secretKey}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        },
      );
      return { url: response.data.url, id: response.data.id };
    } catch (err: any) {
      this.logger.error(`Stripe payment link failed: ${err?.response?.data?.error?.message || err?.message}`);
      throw new Error(`Stripe error: ${err?.response?.data?.error?.message || err?.message}`);
    }
  }

  async getCalendlyEventTypes(tenantId: string): Promise<any[]> {
    const integration = await this.findByType(tenantId, 'calendly');
    if (!integration?.enabled || !integration.config.accessToken) {
      throw new Error('Calendly not configured');
    }

    try {
      const userRes = await axios.get('https://api.calendly.com/users/me', {
        headers: { 'Authorization': `Bearer ${integration.config.accessToken}` },
      });
      const userUri = userRes.data.resource.uri;

      const eventsRes = await axios.get('https://api.calendly.com/event_types', {
        params: { user: userUri },
        headers: { 'Authorization': `Bearer ${integration.config.accessToken}` },
      });
      return eventsRes.data.collection.map((e: any) => ({
        name: e.name,
        duration: e.duration,
        url: e.scheduling_url,
        description: e.description_plain,
      }));
    } catch (err: any) {
      this.logger.error(`Calendly fetch failed: ${err?.message}`);
      throw new Error(`Calendly error: ${err?.message}`);
    }
  }

  async sendEmail(tenantId: string, to: string, subject: string, body: string): Promise<void> {
    const integration = await this.findByType(tenantId, 'email');
    if (!integration?.enabled) {
      this.logger.warn('Email not configured, skipping send');
      return;
    }

    const { provider, apiKey, fromEmail, fromName } = integration.config;

    if (provider === 'resend') {
      try {
        await axios.post(
          'https://api.resend.com/emails',
          {
            from: `${fromName || 'Bot'} <${fromEmail || 'noreply@example.com'}>`,
            to: [to],
            subject,
            html: body,
          },
          { headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' } },
        );
        this.logger.log(`Email sent to ${to} via Resend`);
      } catch (err: any) {
        this.logger.error(`Resend email failed: ${err?.message}`);
        throw new Error(`Email send failed: ${err?.response?.data?.message || err?.message}`);
      }
    } else if (provider === 'sendgrid') {
      try {
        await axios.post(
          'https://api.sendgrid.com/v3/mail/send',
          {
            personalizations: [{ to: [{ email: to }] }],
            from: { email: fromEmail || 'noreply@example.com', name: fromName || 'Bot' },
            subject,
            content: [{ type: 'text/html', value: body }],
          },
          { headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' } },
        );
        this.logger.log(`Email sent to ${to} via SendGrid`);
      } catch (err: any) {
        this.logger.error(`SendGrid email failed: ${err?.message}`);
        throw new Error(`Email send failed: ${err?.response?.data?.message || err?.message}`);
      }
    } else {
      this.logger.warn(`Unknown email provider: ${provider}`);
    }
  }

  async sendWhatsApp(tenantId: string, to: string, message: string): Promise<void> {
    const integration = await this.findByType(tenantId, 'whatsapp');
    if (!integration?.enabled) {
      this.logger.warn('WhatsApp not configured, skipping send');
      return;
    }

    const { phoneNumberId, accessToken } = integration.config;
    try {
      await axios.post(
        `https://graph.facebook.com/${this.graphVersion}/${phoneNumberId}/messages`,
        {
          messaging_product: 'whatsapp',
          to,
          type: 'text',
          text: { body: message },
        },
        {
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
        },
      );
      this.logger.log(`WhatsApp message sent to ${to}`);
    } catch (err: any) {
      this.logger.error(`WhatsApp send failed: ${err?.response?.data?.error?.message || err?.message}`);
      throw new Error(`WhatsApp send failed: ${err?.response?.data?.error?.message || err?.message}`);
    }
  }

  async sendInstagram(tenantId: string, recipientId: string, message: string): Promise<void> {
    const integration = await this.findByType(tenantId, 'instagram');
    if (!integration?.enabled) {
      this.logger.warn('Instagram not configured, skipping send');
      return;
    }

    const { accessToken } = integration.config;
    try {
      await axios.post(
        'https://graph.facebook.com/${this.graphVersion}/me/messages',
        {
          recipient: { id: recipientId },
          messaging_type: 'RESPONSE',
          message: { text: message },
        },
        {
          params: { access_token: accessToken },
          headers: { 'Content-Type': 'application/json' },
        },
      );
      this.logger.log(`Instagram message sent to ${recipientId}`);
    } catch (err: any) {
      this.logger.error(`Instagram send failed: ${err?.response?.data?.error?.message || err?.message}`);
      throw new Error(`Instagram send failed: ${err?.response?.data?.error?.message || err?.message}`);
    }
  }

  async sendTelegram(tenantId: string, chatId: string, message: string): Promise<void> {
    const integration = await this.findByType(tenantId, 'telegram');
    if (!integration?.enabled) {
      this.logger.warn('Telegram not configured, skipping send');
      return;
    }

    const { botToken } = integration.config;
    try {
      await axios.post(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        {
          chat_id: chatId,
          text: message,
          parse_mode: 'HTML',
        },
      );
      this.logger.log(`Telegram message sent to ${chatId}`);
    } catch (err: any) {
      this.logger.error(`Telegram send failed: ${err?.response?.data?.description || err?.message}`);
      throw new Error(`Telegram send failed: ${err?.response?.data?.description || err?.message}`);
    }
  }

  async sendSMS(tenantId: string, to: string, message: string): Promise<void> {
    const integration = await this.findByType(tenantId, 'twilio');
    if (!integration?.enabled) {
      this.logger.warn('Twilio not configured, skipping send');
      return;
    }

    const { accountSid, authToken, fromNumber } = integration.config;
    try {
      await axios.post(
        `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
        new URLSearchParams({
          From: fromNumber,
          To: to,
          Body: message,
        }),
        {
          auth: { username: accountSid, password: authToken },
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        },
      );
      this.logger.log(`SMS sent to ${to}`);
    } catch (err: any) {
      this.logger.error(`Twilio SMS failed: ${err?.response?.data?.message || err?.message}`);
      throw new Error(`SMS send failed: ${err?.response?.data?.message || err?.message}`);
    }
  }

  async getWhatsAppWebhookVerify(tenantId: string, mode: string, token: string, challenge: string): Promise<string | null> {
    const integration = await this.findByType(tenantId, 'whatsapp');
    if (!integration?.enabled) return null;
    const verifyToken = integration.config.verifyToken;
    if (mode === 'subscribe' && token === verifyToken) {
      return challenge;
    }
    return null;
  }
}
