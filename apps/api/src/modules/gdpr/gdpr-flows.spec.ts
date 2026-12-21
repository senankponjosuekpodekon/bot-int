import { describe, it, expect, jest } from '@jest/globals';
import { eraseSubject } from './subject-erasure';
import { streamTenantExport } from './tenant-export';
import { RetentionService } from './retention.service';

/** Fake EntityManager/DataSource: records SQL, every table "exists", configurable row answers. */
const fakeDb = (answers: Array<[RegExp, any]> = []) => {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const query = jest.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (sql.includes('to_regclass')) return [{ t: 'x' }];
    for (const [re, out] of answers) if (re.test(sql)) return typeof out === 'function' ? out(params) : out;
    return /^\s*DELETE/.test(sql) ? [[], 0] : []; // pg returns [rows, count] for DELETE, rows for SELECT
  });
  return { calls, query, db: { query } as any };
};

describe('eraseSubject', () => {
  it('does nothing when the subject matches nothing', async () => {
    const { calls, db } = fakeDb([[/SELECT id FROM leads/, []]]);
    const counts = await eraseSubject(db, 't1', { email: 'nobody@x.io' });
    expect(counts).toEqual({});
    expect(calls.some((c) => /^DELETE/.test(c.sql))).toBe(false);
  });

  it('erases children before parents, always scoped to the tenant', async () => {
    const { calls, db } = fakeDb([
      [/SELECT id FROM leads/, [{ id: 'L1' }]],
      [/SELECT DISTINCT "visitorId"/, [{ visitorId: 'v_1' }]],
      [/SELECT id FROM conversations/, [{ id: 'C1' }]],
    ]);
    await eraseSubject(db, 't1', { email: 'a@b.co' });
    const deletes = calls.filter((c) => /^DELETE/.test(c.sql)).map((c) => c.sql.match(/FROM (\w+)/)![1]);
    expect(deletes.indexOf('messages')).toBeLessThan(deletes.indexOf('conversations'));
    expect(deletes.indexOf('quotes')).toBeLessThan(deletes.indexOf('leads'));
    expect(deletes).toEqual(expect.arrayContaining(['conversation_analytics', 'survey_responses', 'agent_memories', 'lead_comments']));
    // every DELETE on a tenant-owned table carries the tenant id (messages/lead_comments are reached via their parent ids)
    for (const c of calls.filter((c) => /^DELETE FROM (leads|conversations|quotes|survey_responses|agent_memories)/.test(c.sql))) {
      expect(c.params).toContain('t1');
    }
  });
});

describe('streamTenantExport', () => {
  it('writes valid JSON, omits secret columns and paginates by keyset', async () => {
    let page = 0;
    const { calls, db } = fakeDb([
      [/FROM "users"/, () => [{ id: 'u1', doc: { id: 'u1', email: 'a@b.co' } }]],
      [/FROM "leads"/, () => (page++ === 0 ? Array.from({ length: 500 }, (_, i) => ({ id: `l${i}`, doc: { id: `l${i}` } })) : [{ id: 'l999', doc: { id: 'l999' } }])],
    ]);
    let out = '';
    await streamTenantExport(db, 't1', { write: (c: string) => (out += c) });
    const parsed = JSON.parse(out);
    expect(parsed.tenantId).toBe('t1');
    expect(parsed.tables.users).toHaveLength(1);
    expect(parsed.tables.leads).toHaveLength(501);
    const sql = calls.map((c) => c.sql).join('\n');
    expect(sql).toContain(`ARRAY['password']`); // users: credentials never exported
    expect(sql).toContain(`ARRAY['keyHash']`);
    expect(sql).toContain(`ARRAY['secret']`);
    expect(calls.some((c) => c.sql.includes('FROM "leads"') && c.sql.includes('t.id > $2'))).toBe(true);
    expect(sql).not.toContain('FROM "sessions"');
    expect(sql).not.toContain('FROM "refresh_tokens"');
  });
});

describe('RetentionService', () => {
  const make = (answers: Array<[RegExp, any]> = []) => {
    const { calls, db } = fakeDb(answers);
    return { calls, svc: new RetentionService(db as any) };
  };

  it('purges technical data by default and keeps conversations', async () => {
    delete process.env.RETENTION_CONVERSATION_DAYS;
    const { calls, svc } = make();
    const report = await svc.runDaily();
    expect(Object.keys(report)).toEqual(expect.arrayContaining(['sessions', 'refresh_tokens', 'jobs', 'agent_memories', 'audit_logs']));
    expect(report.messages).toBeUndefined();
    expect(calls.some((c) => /FROM "conversations"/.test(c.sql))).toBe(false);
  });

  it('purges conversation data once a period is configured, messages first', async () => {
    process.env.RETENTION_CONVERSATION_DAYS = '90';
    try {
      const { calls, svc } = make();
      await svc.runDaily();
      const order = calls.filter((c) => /^DELETE/.test(c.sql)).map((c) => c.sql.match(/DELETE FROM "(\w+)"/)![1]);
      expect(order.indexOf('messages')).toBeLessThan(order.indexOf('conversations'));
    } finally {
      delete process.env.RETENTION_CONVERSATION_DAYS;
    }
  });

  it('deletes in batches until a short batch is returned', async () => {
    let n = 0;
    const { svc } = make([[/^DELETE/, () => [[], n++ < 2 ? 5000 : 12]]]);
    expect(await svc.purge('jobs', 'true', [])).toBe(5000 + 5000 + 12);
  });
});
