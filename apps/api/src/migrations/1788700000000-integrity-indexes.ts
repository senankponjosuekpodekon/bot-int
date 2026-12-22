import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Integrity + performance indexes found by the data-layer audit.
 * - Every statement is guarded: a missing table/column is skipped, and a UNIQUE index that would
 *   fail because of pre-existing duplicate rows is skipped with a WARNING (clean the data, then
 *   re-run the printed statement) instead of blocking application start-up.
 * - Plain CREATE INDEX (not CONCURRENTLY) because TypeORM runs migrations in a transaction;
 *   the tables involved are small-to-medium and each index takes a brief write lock.
 */
export class IntegrityIndexes1788700000000 implements MigrationInterface {
  name = 'IntegrityIndexes1788700000000';

  private async hasColumns(qr: QueryRunner, table: string, columns: string[]): Promise<boolean> {
    const rows: Array<{ column_name: string }> = await qr.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
      [table],
    );
    const have = new Set(rows.map((r) => r.column_name));
    return columns.every((c) => have.has(c));
  }

  private async index(qr: QueryRunner, name: string, table: string, columns: string[], expr?: string, where?: string) {
    if (!(await this.hasColumns(qr, table, columns))) return;
    const target = expr ?? columns.map((c) => `"${c}"`).join(', ');
    await qr.query(
      `CREATE INDEX IF NOT EXISTS "${name}" ON "${table}" (${target})${where ? ` WHERE ${where}` : ''}`,
    );
  }

  private async unique(qr: QueryRunner, name: string, table: string, columns: string[], expr: string, where: string) {
    if (!(await this.hasColumns(qr, table, columns))) return;
    const stmt = `CREATE UNIQUE INDEX IF NOT EXISTS "${name}" ON "${table}" (${expr}) WHERE ${where}`;
    await qr.query(`
      DO $mig$
      BEGIN
        ${stmt};
      EXCEPTION WHEN unique_violation THEN
        RAISE WARNING 'Skipped unique index ${name}: duplicate rows exist. Deduplicate then run: ${stmt.replace(/'/g, "''")}';
      END
      $mig$;
    `);
  }

  public async up(qr: QueryRunner): Promise<void> {
    // Uniqueness
    await this.unique(qr, 'UQ_integrations_whatsapp_phone', 'integrations', ['type', 'config'],
      `(config->>'phoneNumberId')`, `type = 'whatsapp' AND config->>'phoneNumberId' IS NOT NULL`);
    await this.unique(qr, 'UQ_site_configs_custom_domain', 'site_configs', ['customDomain'],
      `"customDomain"`, `"customDomain" IS NOT NULL AND "customDomain" <> ''`);
    await this.unique(qr, 'UQ_site_configs_subdomain', 'site_configs', ['subdomain'],
      `"subdomain"`, `"subdomain" IS NOT NULL AND "subdomain" <> ''`);
    await this.unique(qr, 'UQ_products_tenant_sku', 'products', ['tenantId', 'sku'],
      `"tenantId", "sku"`, `"sku" IS NOT NULL AND "sku" <> ''`);

    // Foreign keys / hot filters without an index
    await this.index(qr, 'IDX_conversations_leadId', 'conversations', ['leadId']);
    await this.index(qr, 'IDX_survey_responses_surveyId', 'survey_responses', ['surveyId']);
    await this.index(qr, 'IDX_survey_responses_tenantId', 'survey_responses', ['tenantId']);
    await this.index(qr, 'IDX_survey_responses_leadId', 'survey_responses', ['leadId']);
    await this.index(qr, 'IDX_users_tenantId', 'users', ['tenantId']);
    await this.index(qr, 'IDX_integrations_tenantId', 'integrations', ['tenantId']);
    await this.index(qr, 'IDX_refresh_tokens_userId', 'refresh_tokens', ['userId']);
    await this.index(qr, 'IDX_refresh_tokens_expiresAt', 'refresh_tokens', ['expiresAt']);
    await this.index(qr, 'IDX_sessions_expiresAt', 'sessions', ['expiresAt']);
    await this.index(qr, 'IDX_site_configs_agentId', 'site_configs', ['agentId']);
    await this.index(qr, 'IDX_surveys_agentId', 'surveys', ['agentId']);
    await this.index(qr, 'IDX_conversation_analytics_tenantId', 'conversation_analytics', ['tenantId']);
    await this.index(qr, 'IDX_conversation_analytics_intent', 'conversation_analytics', ['tenantId', 'detectedIntent']);
    await this.index(qr, 'IDX_subscriptions_stripeCustomerId', 'subscriptions', ['stripeCustomerId']);
    await this.index(qr, 'IDX_subscriptions_stripeSubscriptionId', 'subscriptions', ['stripeSubscriptionId']);
    await this.index(qr, 'IDX_knowledge_chunks_documentId', 'knowledge_chunks', ['documentId']);
    // Hot-lead cron runs every 5 minutes on (status = hot AND notified = false)
    await this.index(qr, 'IDX_leads_hot_unnotified', 'leads', ['status', 'notified'], `"tenantId"`, `"notified" = false`);
  }

  public async down(): Promise<void> {
    // no-op: indexes are harmless to keep and re-creating them is idempotent.
  }
}
