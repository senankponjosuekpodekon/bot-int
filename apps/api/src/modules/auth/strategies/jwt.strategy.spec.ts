import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { UnauthorizedException } from '@nestjs/common';

const { JwtStrategy } = await import('./jwt.strategy');

describe('JwtStrategy session binding', () => {
  let strategy: any;
  let query: jest.Mock;
  const user = { id: 'u-1', tenantId: 't-1', role: 'admin', isActive: true };

  beforeEach(() => {
    query = jest.fn().mockImplementation((sql: string) => {
      if (sql.includes('FROM tenants')) return Promise.resolve([{ isActive: true }]);
      if (sql.includes('FROM sessions')) return Promise.resolve([{ ok: 1 }]);
      return Promise.resolve([]);
    });
    const userRepo: any = {
      findOne: jest.fn().mockResolvedValue(user),
      manager: { query },
    };
    const config: any = { get: () => 'test-secret' };
    strategy = new JwtStrategy(config, userRepo);
  });

  it('accepts a token whose session is active', async () => {
    await expect(strategy.validate({ sub: 'u-1', tenantId: 't-1', sid: 'tok-1' })).resolves.toMatchObject({ id: 'u-1' });
  });

  it('rejects a token whose session row is gone (revoked)', async () => {
    query.mockImplementation((sql: string) => {
      if (sql.includes('FROM tenants')) return Promise.resolve([{ isActive: true }]);
      return Promise.resolve([]); // no session row
    });
    await expect(strategy.validate({ sub: 'u-1', tenantId: 't-1', sid: 'tok-1' })).rejects.toThrow(UnauthorizedException);
  });

  it('accepts legacy tokens without sid (pre-session-binding)', async () => {
    await expect(strategy.validate({ sub: 'u-1', tenantId: 't-1' })).resolves.toMatchObject({ id: 'u-1' });
  });

  it('caches the session lookup briefly', async () => {
    await strategy.validate({ sub: 'u-1', tenantId: 't-1', sid: 'tok-1' });
    await strategy.validate({ sub: 'u-1', tenantId: 't-1', sid: 'tok-1' });
    const sessionQueries = query.mock.calls.filter(([sql]: [string]) => String(sql).includes('FROM sessions'));
    expect(sessionQueries.length).toBe(1);
  });
});
