import { CronLockModule } from './common/cron-lock';
import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule, TypeOrmModuleOptions } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { AuthModule } from './modules/auth/auth.module';
import { TenantsModule } from './modules/tenants/tenants.module';
import { BusinessModule } from './modules/business/business.module';
import { AgentsModule } from './modules/agents/agents.module';
import { ChatModule } from './modules/chat/chat.module';
import { KnowledgeModule } from './modules/knowledge/knowledge.module';
import { LeadsModule } from './modules/leads/leads.module';
import { ProductsModule } from './modules/products/products.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { FlowsModule } from './modules/flows/flows.module';
import { IntelligenceModule } from './modules/intelligence/intelligence.module';
import { QuotesModule } from './modules/quotes/quotes.module';
import { WidgetModule } from './modules/widget/widget.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { SurveysModule } from './modules/surveys/surveys.module';
import { SiteModule } from './modules/site/site.module';
import { BillingModule } from './modules/billing/billing.module';
import { AdminModule } from './modules/admin/admin.module';
import { RegionsModule } from './modules/regions/regions.module';
import { WebhooksModule } from './modules/webhooks/webhooks.module';
import { ChannelsModule } from './modules/channels/channels.module';
import { GdprModule } from './modules/gdpr/gdpr.module';
import { QueueModule } from './modules/queue/queue.module';
import { MarketplaceModule } from './modules/marketplace/marketplace.module';
import { LoggingMiddleware } from './common/logging.middleware';
import { CacheModule } from './common/cache.module';
import { MetricsModule } from './common/metrics.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => [{
        ttl: config.get<number>('THROTTLE_TTL', 60000),
        limit: config.get<number>('THROTTLE_LIMIT', 100),
      }],
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService): TypeOrmModuleOptions => {
        const databaseUrl = config.get<string>('DATABASE_URL');
        return {
          type: 'postgres',
          // DATABASE_URL (e.g. Neon) takes precedence over individual DB_* vars.
          ...(databaseUrl
            ? {
                url: databaseUrl,
                // sslmode=require: verify the server certificate by default (Neon et al. present valid
                // ones). Opt out only for a provider with a self-signed cert: DB_SSL_REJECT_UNAUTHORIZED=false.
                ssl: databaseUrl.includes('sslmode=require')
                  ? { rejectUnauthorized: config.get('DB_SSL_REJECT_UNAUTHORIZED', 'true') !== 'false' }
                  : undefined,
              }
            : {
                host: config.get<string>('DB_HOST', 'localhost'),
                port: config.get<number>('DB_PORT', 5432),
                username: config.get<string>('DB_USER', 'postgres'),
                password: config.get<string>('DB_PASSWORD', 'postgres'),
                database: config.get<string>('DB_NAME', 'stiamond_agent'),
              }),
          entities: [__dirname + '/**/*.entity{.ts,.js}'],
          migrations: [__dirname + '/migrations/*{.ts,.js}'],
          // DB_SYNC is honoured ONLY outside production. In production the schema is managed by
          // migrations exclusively (a copied `.env` with DB_SYNC=true used to disable them silently).
          migrationsRun: config.get('NODE_ENV') === 'production' || config.get('DB_SYNC') !== 'true',
          synchronize: config.get('NODE_ENV') !== 'production' && config.get('DB_SYNC') === 'true',
          logging: config.get('NODE_ENV') === 'development',
          poolSize: config.get<number>('DB_POOL_SIZE', 10),
          extra: {
            max: config.get<number>('DB_POOL_SIZE', 10),
            connectionTimeoutMillis: 10000,
            idleTimeoutMillis: 30000,
          },
        };
      },
    }),
    CacheModule,
    MetricsModule,
    AuthModule,
    TenantsModule,
    BusinessModule,
    AgentsModule,
    ChatModule,
    KnowledgeModule,
    LeadsModule,
    ProductsModule,
    AnalyticsModule,
    IntegrationsModule,
    FlowsModule,
    IntelligenceModule,
    QuotesModule,
    WidgetModule,
    NotificationsModule,
    SurveysModule,
    SiteModule,
    BillingModule,
    AdminModule,
    RegionsModule,
    WebhooksModule,
    ChannelsModule,
    GdprModule,
    CronLockModule,
    QueueModule,
    MarketplaceModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(LoggingMiddleware).forRoutes('*path');
  }
}
