import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Webhook routes of the public API now require the `webhooks:manage` scope. Before this change they were
 * unscoped, so every existing key could manage webhooks: grant the scope to existing keys to keep them
 * working (tenants can then narrow them). Keys created afterwards only get the scopes they ask for.
 */
export class ApiKeyWebhookScope1788900000000 implements MigrationInterface {
  name = 'ApiKeyWebhookScope1788900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF to_regclass('public."api_keys"') IS NOT NULL THEN
          UPDATE "api_keys"
             SET "scopes" = '["chat:send","chat:history","agents:read","webhooks:manage"]'::json
           WHERE "scopes" IS NULL;

          UPDATE "api_keys"
             SET "scopes" = (("scopes"::jsonb) || '["webhooks:manage"]'::jsonb)::json
           WHERE "scopes" IS NOT NULL
             AND NOT (("scopes"::jsonb) ? 'webhooks:manage')
             AND NOT (("scopes"::jsonb) ? '*');
        END IF;
      END $$;
    `);
  }

  public async down(): Promise<void> {
    // no-op: cannot tell which keys already had the scope before the migration.
  }
}
