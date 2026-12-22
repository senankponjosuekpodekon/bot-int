import { describe, it, expect, jest } from '@jest/globals';
import { eraseTenantRows } from './tenant-erasure';

describe('eraseTenantRows', () => {
  it('deletes existing tables, skips missing ones and removes audit_logs last', async () => {
    const calls: string[] = [];
    const em: any = {
      query: jest.fn(async (sql: string, params: any[]) => {
        if (sql.includes('to_regclass')) return [{ t: params[0].includes('"jobs"') ? null : 'x' }];
        calls.push(sql);
        return [[], 2];
      }),
    };
    const counts = await eraseTenantRows(em, 't1');
    expect(calls.some((c) => c.includes('FROM "jobs"'))).toBe(false); // missing table skipped, no abort
    expect(counts.messages).toBe(2);
    expect(calls[0]).toContain('FROM messages WHERE "conversationId" IN'); // never a joined delete
    expect(calls[calls.length - 1]).toContain('FROM "audit_logs"');
    expect(calls.every((c) => !c.includes('JOIN'))).toBe(true);
  });
});
