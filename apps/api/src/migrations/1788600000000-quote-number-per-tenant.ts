import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Quote numbers restart at 0001 for every tenant, so the global UNIQUE on "quoteNumber"
 * made the second tenant's first quote fail. Replace it with UNIQUE ("tenantId","quoteNumber").
 */
export class QuoteNumberPerTenant1788600000000 implements MigrationInterface {
  name = 'QuoteNumberPerTenant1788600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Drop every unique constraint/index that covers only "quoteNumber" (name is auto-generated).
    await queryRunner.query(`
      DO $$
      DECLARE r record;
      BEGIN
        FOR r IN
          SELECT c.conname
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          WHERE t.relname = 'quotes' AND c.contype = 'u'
            AND (SELECT array_agg(a.attname::text) FROM pg_attribute a
                 WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)) = ARRAY['quoteNumber']
        LOOP
          EXECUTE format('ALTER TABLE "quotes" DROP CONSTRAINT %I', r.conname);
        END LOOP;
      END $$;
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_quotes_tenant_number" ON "quotes" ("tenantId", "quoteNumber")`,
    );
  }

  public async down(): Promise<void> {
    // no-op: restoring a global unique could fail on data created after the change.
  }
}
