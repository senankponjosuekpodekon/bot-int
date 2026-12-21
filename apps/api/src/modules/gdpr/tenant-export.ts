import type { DataSource } from 'typeorm';

/**
 * Tables exported per tenant. `omit` lists columns that must never leave the system (credentials,
 * hashes, secrets). Sessions, refresh tokens, jobs, embeddings and chunks are deliberately excluded
 * (security material / derived data).
 */
const EXPORT_TABLES: Array<{ table: string; omit?: string[] }> = [
  { table: 'users', omit: ['password'] },
  { table: 'businesses' },
  { table: 'agents' },
  { table: 'leads' },
  { table: 'conversations' },
  { table: 'conversation_analytics' },
  { table: 'flow_executions' },
  { table: 'chat_flows' },
  { table: 'surveys' },
  { table: 'survey_responses' },
  { table: 'quotes' },
  { table: 'products' },
  { table: 'product_imports' },
  { table: 'product_import_sources', omit: ['config'] },
  { table: 'knowledge_documents', omit: ['embedding'] },
  { table: 'agent_memories' },
  { table: 'agent_workflows' },
  { table: 'agent_feedback' },
  { table: 'pending_actions' },
  { table: 'site_configs' },
  { table: 'subscriptions' },
  { table: 'api_keys', omit: ['keyHash'] },
  { table: 'integrations', omit: ['config'] },
  { table: 'webhook_endpoints', omit: ['secret'] },
  { table: 'audit_logs' },
];
/** Child tables without their own tenantId, reached through their tenant-owned parent. */
const CHILD_TABLES: Array<{ table: string; parent: string; fk: string }> = [
  { table: 'messages', parent: 'conversations', fk: 'conversationId' },
  { table: 'lead_comments', parent: 'leads', fk: 'leadId' },
];

const BATCH = 500;

/** Minimal sink so the exporter works with an Express response or an in-memory buffer. */
export interface ExportSink {
  write(chunk: string): unknown;
}

/**
 * Stream the whole tenant export as one JSON document without ever holding it in memory:
 * keyset pagination (id > last, ORDER BY id) in batches of 500 rows per table.
 */
export async function streamTenantExport(ds: DataSource, tenantId: string, out: ExportSink): Promise<void> {
  const exists = async (t: string) => !!(await ds.query(`SELECT to_regclass($1) AS t`, [`public."${t}"`]))?.[0]?.t;
  const strip = (omit?: string[]) => (omit?.length ? ` - ARRAY[${omit.map((c) => `'${c}'`).join(',')}]::text[]` : '');

  out.write(`{"exportedAt":${JSON.stringify(new Date().toISOString())},"tenantId":${JSON.stringify(tenantId)},"tables":{`);
  let firstTable = true;

  const dump = async (name: string, sql: (afterId: string | null) => { text: string; params: any[] }) => {
    out.write(`${firstTable ? '' : ','}${JSON.stringify(name)}:[`);
    firstTable = false;
    let afterId: string | null = null;
    let firstRow = true;
    for (;;) {
      const { text, params } = sql(afterId);
      const rows: Array<{ id: string; doc: any }> = await ds.query(text, params);
      if (!rows.length) break;
      for (const r of rows) {
        out.write(`${firstRow ? '' : ','}${JSON.stringify(r.doc)}`);
        firstRow = false;
      }
      afterId = rows[rows.length - 1].id;
      if (rows.length < BATCH) break;
    }
    out.write(']');
  };

  for (const { table, omit } of EXPORT_TABLES) {
    if (!(await exists(table))) continue;
    await dump(table, (after) => ({
      text: `SELECT t.id::text AS id, (to_jsonb(t)${strip(omit)}) AS doc FROM "${table}" t
             WHERE t."tenantId" = $1 ${after ? 'AND t.id > $2' : ''} ORDER BY t.id LIMIT ${BATCH}`,
      params: after ? [tenantId, after] : [tenantId],
    }));
  }
  for (const { table, parent, fk } of CHILD_TABLES) {
    if (!(await exists(table))) continue;
    await dump(table, (after) => ({
      text: `SELECT t.id::text AS id, to_jsonb(t) AS doc FROM "${table}" t
             WHERE t."${fk}" IN (SELECT id FROM "${parent}" WHERE "tenantId" = $1) ${after ? 'AND t.id > $2' : ''}
             ORDER BY t.id LIMIT ${BATCH}`,
      params: after ? [tenantId, after] : [tenantId],
    }));
  }
  out.write('}}');
}
