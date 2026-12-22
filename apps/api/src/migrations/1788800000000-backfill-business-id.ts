import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Rows created before multi-business support (or by channel webhooks) can have a NULL "businessId",
 * which silently bypasses business scoping. Backfill them with the tenant's default business.
 *
 * NOT NULL is deliberately NOT enforced here: several write paths (webhooks, imports) can still
 * insert without a businessId. Enforce it in a later migration once those paths always resolve one
 * and `SELECT count(*) ... WHERE "businessId" IS NULL` returns 0 on production.
 */
const TABLES = [
  'agents', 'agent_memories', 'agent_workflows', 'pending_actions', 'agent_feedback',
  'conversations', 'chat_flows', 'knowledge_documents', 'lead_comments', 'leads',
  'products', 'quotes', 'surveys', 'site_configs',
];

export class BackfillBusinessId1788800000000 implements MigrationInterface {
  name = 'BackfillBusinessId1788800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const t of TABLES) {
      await queryRunner.query(`
        DO $$
        BEGIN
          IF to_regclass('public."${t}"') IS NOT NULL
             AND EXISTS (SELECT 1 FROM information_schema.columns
                         WHERE table_name = '${t}' AND column_name = 'businessId') THEN
            -- the two sides mix uuid and varchar tenantId columns across tables: compare as text,
            -- otherwise PostgreSQL rejects the query at plan time even on empty tables.
            UPDATE "${t}" x
               SET "businessId" = (
                 SELECT b.id FROM "businesses" b
                  WHERE b."tenantId"::text = x."tenantId"::text::text
                  ORDER BY b."isDefault" DESC, b."createdAt" ASC LIMIT 1)
             WHERE x."businessId" IS NULL
               AND EXISTS (SELECT 1 FROM "businesses" b WHERE b."tenantId"::text = x."tenantId"::text::text);
          END IF;
        END $$;
      `);
    }
  }

  public async down(): Promise<void> {
    // no-op: the previous NULLs cannot be reconstructed.
  }
}
