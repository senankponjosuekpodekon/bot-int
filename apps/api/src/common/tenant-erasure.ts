import type { EntityManager } from 'typeorm';

/** Child tables with no tenantId column: deleted through their tenant-owned parent. */
const CHILD_DELETES: Array<[string, string]> = [
  ['messages', `DELETE FROM messages WHERE "conversationId" IN (SELECT id FROM conversations WHERE "tenantId" = $1)`],
  ['knowledge_chunks', `DELETE FROM knowledge_chunks WHERE "documentId" IN (SELECT id FROM knowledge_documents WHERE "tenantId" = $1)`],
  ['lead_comments', `DELETE FROM lead_comments WHERE "leadId" IN (SELECT id FROM leads WHERE "tenantId" = $1)`],
];

/** Tables with their own tenantId column, children first. audit_logs goes last. */
const TENANT_TABLES = [
  'conversation_analytics',
  'flow_executions',
  'survey_responses',
  'pending_actions',
  'agent_memories',
  'agent_workflows',
  'agent_feedback',
  'conversations',
  'leads',
  'agent_leads',
  'product_imports',
  'product_import_sources',
  'products',
  'quotes',
  'surveys',
  'knowledge_documents',
  'webhook_endpoints',
  'integrations',
  'jobs',
  'api_keys',
  'subscriptions',
  'sessions',
  'refresh_tokens',
  'insights',
  // platform_insights is deliberately absent: it is platform-wide aggregate data with no
  // tenantId column — filtering by it aborts the whole erasure transaction.
  'chat_flows',
  'site_configs',
  'marketplace_installs',
  'agents',
  'users',
  'businesses',
  'audit_logs',
];

/**
 * Delete every row owned by a tenant. Must run inside a transaction (pass the
 * transaction's EntityManager). Tables missing on older schemas are skipped by checking
 * to_regclass first: catching an "undefined table" error would abort the whole
 * Postgres transaction. The tenant row itself is NOT deleted here.
 */
export async function eraseTenantRows(em: EntityManager, tenantId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const exists = async (table: string): Promise<boolean> => {
    const rows = await em.query(`SELECT to_regclass($1) AS t`, [`public."${table}"`]);
    return !!rows?.[0]?.t;
  };

  for (const [table, sql] of CHILD_DELETES) {
    if (!(await exists(table))) continue;
    const res = await em.query(sql, [tenantId]);
    counts[table] = Array.isArray(res) ? (res[1] ?? 0) : 0;
  }
  for (const table of TENANT_TABLES) {
    if (!(await exists(table))) continue;
    const res = await em.query(`DELETE FROM "${table}" WHERE "tenantId" = $1`, [tenantId]);
    counts[table] = Array.isArray(res) ? (res[1] ?? 0) : 0;
  }
  return counts;
}
