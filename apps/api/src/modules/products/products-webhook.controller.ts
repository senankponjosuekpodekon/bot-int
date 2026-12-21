import { Body, Controller, Headers, Param, ParseUUIDPipe, Post, Req, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';;
import { ProductsService } from './products.service';
import { SurveysService } from '../surveys/surveys.service';
import { ProductImportSource } from './product-import-source.entity';
import { verifyShopifyHmac } from './shopify-hmac';

@Controller('products/webhook')
export class ProductsWebhookController {
  constructor(
    private readonly productsService: ProductsService,
    private readonly surveysService: SurveysService,
    private readonly config: ConfigService,
    @InjectRepository(ProductImportSource)
    private readonly sourceRepo: Repository<ProductImportSource>,
  ) {}

  private readonly seen = new Map<string, number>(); // X-Shopify-Webhook-Id replay guard (best effort)

  @Post('shopify/:tenantId')
  async shopifyWebhook(
    @Param('tenantId', new ParseUUIDPipe()) tenantId: string,
    @Headers() headers: any,
    @Body() body: any,
    @Req() req: Request,
  ) {
    // Per-tenant secret (stored on the shopify import source) with the global one as fallback.
    const source = await this.sourceRepo.findOne({ where: { tenantId, source: 'shopify' as any } });
    const secrets = [source?.config?.webhookSecret, this.config.get<string>('SHOPIFY_WEBHOOK_SECRET')];
    const rawBody = (req as any).rawBody as Buffer | undefined;
    if (!verifyShopifyHmac(rawBody, headers['x-shopify-hmac-sha256'], secrets)) {
      throw new UnauthorizedException('Invalid Shopify webhook signature');
    }

    const webhookId = headers['x-shopify-webhook-id'];
    if (webhookId) {
      const now = Date.now();
      for (const [k, t] of this.seen) if (now - t > 3600_000) this.seen.delete(k);
      const key = `${tenantId}:${webhookId}`;
      if (this.seen.has(key)) return { received: true, duplicate: true };
      this.seen.set(key, now);
    }

    const topic = headers['x-shopify-topic'] || '';

    if (topic.startsWith('orders/') || topic === 'orders/create') {
      const customerEmail = body?.customer?.email || body?.email || '';
      const customerName = body?.customer?.first_name
        ? `${body.customer.first_name} ${body.customer.last_name || ''}`.trim()
        : '';
      if (customerEmail) {
        try {
          await this.surveysService.triggerPostPurchaseByOrder(tenantId, customerEmail, customerName);
        } catch {
          // Survey trigger is optional
        }
      }
      return { received: true, action: 'survey_triggered' };
    }

    await this.productsService.handleShopifyWebhook(tenantId, topic, body);
    return { received: true };
  }
}
