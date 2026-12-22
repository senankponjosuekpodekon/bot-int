import { Controller, Post, Req, Res, Headers, BadRequestException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { BillingService } from './billing.service';
import { verifyStripeSignature } from './stripe-signature';

@Controller('billing')
export class BillingWebhookController {
  private readonly logger = new Logger(BillingWebhookController.name);
  private readonly seenEvents = new Map<string, number>(); // best-effort replay guard (single instance)

  constructor(
    private readonly billingService: BillingService,
    private readonly config: ConfigService,
  ) {}

  @Post('webhook')
  async handleWebhook(
    @Req() req: Request,
    @Res() res: Response,
    @Headers('stripe-signature') signature: string,
  ) {
    if (!signature) throw new BadRequestException('Missing stripe-signature header');

    const secret = this.config.get('STRIPE_WEBHOOK_SECRET');
    if (!secret) throw new BadRequestException('Stripe webhook secret not configured');

    let event: any;
    try {
      event = verifyStripeSignature((req as any).rawBody, signature, secret);
    } catch (err: any) {
      this.logger.warn(`Stripe webhook rejected: ${err.message}`);
      return res.status(400).json({ error: 'Invalid webhook' });
    }

    if (event?.id && this.alreadySeen(event.id)) return res.json({ received: true, duplicate: true });

    try {
      await this.billingService.handleStripeWebhook(event);
      return res.json({ received: true });
    } catch (err: any) {
      this.logger.error(`Stripe webhook ${event?.id} failed: ${err.message}`);
      if (event?.id) this.seenEvents.delete(event.id); // let Stripe retry
      return res.status(500).json({ error: 'Webhook handler failed' });
    }
  }

  private alreadySeen(id: string): boolean {
    const now = Date.now();
    for (const [k, t] of this.seenEvents) if (now - t > 3600_000) this.seenEvents.delete(k);
    if (this.seenEvents.has(id)) return true;
    this.seenEvents.set(id, now);
    return false;
  }

  // Stripe allows /webhooks as well as /webhook
  @Post('webhooks')
  async handleWebhooks(
    @Req() req: Request,
    @Res() res: Response,
    @Headers('stripe-signature') signature: string,
  ) {
    return this.handleWebhook(req, res, signature);
  }
}
