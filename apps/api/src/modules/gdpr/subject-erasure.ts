import type { EntityManager } from 'typeorm';

export interface SubjectRef {
  leadId?: string;
  visitorId?: string;
  email?: string;
}

/**
 * Erase everything held about ONE person (GDPR Art. 17), scoped to a tenant, inside the caller's
 * transaction. The subject is identified by lead id, visitor id and/or e-mail; every lead,
 * conversation and visitor id reachable from those is erased together.
 * Tables without a foreign key to leads/conversations (analytics, survey responses, memories) are
 * handled explicitly. Returns row counts only - never the erased content.
 */
export async function eraseSubject(em: EntityManager, tenantId: string, subject: SubjectRef): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const exists = async (table: string) => !!(await em.query(`SELECT to_regclass($1) AS t`, [`public."${table}"`]))?.[0]?.t;
  const run = async (label: string, table: string, sql: string, params: any[]) => {
    if (!(await exists(table))) return;
    const res = await em.query(sql, params);
    counts[label] = Array.isArray(res) ? (res[1] ?? 0) : 0;
  };

  // 1. Resolve the subject to concrete ids (tenant-scoped, so another tenant's data is never touched)
  const leadIds = new Set<string>();
  if (subject.leadId) leadIds.add(subject.leadId);
  if (subject.email) {
    const rows = await em.query(`SELECT id FROM leads WHERE "tenantId" = $1 AND lower(email) = lower($2)`, [tenantId, subject.email]);
    rows.forEach((r: any) => leadIds.add(r.id));
  }
  const visitorIds = new Set<string>();
  if (subject.visitorId) visitorIds.add(subject.visitorId);

  const leads = [...leadIds];
  if (leads.length) {
    const rows = await em.query(
      `SELECT DISTINCT "visitorId" FROM conversations WHERE "tenantId" = $1 AND "leadId" = ANY($2::uuid[]) AND "visitorId" IS NOT NULL`,
      [tenantId, leads],
    );
    rows.forEach((r: any) => visitorIds.add(r.visitorId));
  }
  const visitors = [...visitorIds];
  if (!leads.length && !visitors.length) return counts;

  const convRows = await em.query(
    `SELECT id FROM conversations WHERE "tenantId" = $1 AND ("leadId" = ANY($2::uuid[]) OR "visitorId" = ANY($3::text[]))`,
    [tenantId, leads, visitors],
  );
  const convs: string[] = convRows.map((r: any) => r.id);
  const scopeIds = [...leads, ...visitors, ...convs];

  // 2. Children first
  if (convs.length) {
    await run('messages', 'messages', `DELETE FROM messages WHERE "conversationId" = ANY($1::uuid[])`, [convs]);
    await run('flow_executions', 'flow_executions', `DELETE FROM flow_executions WHERE "tenantId" = $1 AND "conversationId" = ANY($2::uuid[])`, [tenantId, convs]);
    await run('pending_actions', 'pending_actions', `DELETE FROM pending_actions WHERE "tenantId" = $1 AND "conversationId" = ANY($2::uuid[])`, [tenantId, convs]);
  }
  await run('conversation_analytics', 'conversation_analytics',
    `DELETE FROM conversation_analytics WHERE "tenantId" = $1 AND ("conversationId" = ANY($2::uuid[]) OR "leadId" = ANY($3::uuid[]))`, [tenantId, convs, leads]);
  await run('survey_responses', 'survey_responses',
    `DELETE FROM survey_responses WHERE "tenantId" = $1 AND ("leadId" = ANY($2::uuid[]) OR "conversationId" = ANY($3::uuid[]) OR "visitorId" = ANY($4::text[]))`,
    [tenantId, leads, convs, visitors]);
  await run('agent_memories', 'agent_memories',
    `DELETE FROM agent_memories WHERE "tenantId" = $1 AND scope IN ('visitor', 'lead') AND "scopeId" = ANY($2::text[])`, [tenantId, scopeIds]);
  if (leads.length) {
    await run('quotes', 'quotes', `DELETE FROM quotes WHERE "tenantId" = $1 AND "leadId" = ANY($2::uuid[])`, [tenantId, leads]);
    await run('lead_comments', 'lead_comments', `DELETE FROM lead_comments WHERE "leadId" = ANY($1::uuid[])`, [leads]);
  }

  // 3. Parents
  if (convs.length) await run('conversations', 'conversations', `DELETE FROM conversations WHERE "tenantId" = $1 AND id = ANY($2::uuid[])`, [tenantId, convs]);
  if (leads.length) await run('leads', 'leads', `DELETE FROM leads WHERE "tenantId" = $1 AND id = ANY($2::uuid[])`, [tenantId, leads]);
  return counts;
}
