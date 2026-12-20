import { describe, it, expect, jest } from '@jest/globals';
import { of, throwError, lastValueFrom } from 'rxjs';
import { Reflector } from '@nestjs/core';
import { AuditInterceptor } from './audit.interceptor';

const ctx = (req: any, res: any = { statusCode: 201 }) =>
  ({
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    getHandler: () => () => undefined,
    getClass: () => class QuotesController {},
  }) as any;

describe('AuditInterceptor', () => {
  const make = () => {
    const gdpr: any = { logAudit: jest.fn(async () => undefined) };
    return { gdpr, interceptor: new AuditInterceptor(gdpr, new Reflector()) };
  };

  it('logs a successful mutation with the acting user, without the body', async () => {
    const { gdpr, interceptor } = make();
    const req = { method: 'DELETE', path: '/quotes/1', params: { id: '1' }, ip: '1.2.3.4', user: { id: 'u', tenantId: 't' }, body: { secret: 'x' } };
    await lastValueFrom(interceptor.intercept(ctx(req), { handle: () => of('ok') }));
    const [tenant, action, resource, rid, uid, details] = gdpr.logAudit.mock.calls[0] as any[];
    expect([tenant, action, resource, rid, uid]).toEqual(['t', 'delete', 'quotes', '1', 'u']);
    expect(JSON.stringify(details)).not.toContain('secret');
  });
  it('also logs failed mutations', async () => {
    const { gdpr, interceptor } = make();
    const req = { method: 'POST', path: '/quotes', params: {}, user: { id: 'u', tenantId: 't' } };
    await expect(
      lastValueFrom(interceptor.intercept(ctx(req), { handle: () => throwError(() => Object.assign(new Error('x'), { status: 403 })) })),
    ).rejects.toThrow();
    expect((gdpr.logAudit.mock.calls[0] as any[])[5]).toMatchObject({ status: 403 });
  });
  it('ignores reads, anonymous calls and noisy paths', async () => {
    const { gdpr, interceptor } = make();
    for (const req of [
      { method: 'GET', path: '/x', user: { id: 'u', tenantId: 't' } },
      { method: 'POST', path: '/x', user: undefined },
      { method: 'POST', path: '/chat/1/typing', user: { id: 'u', tenantId: 't' } },
    ]) await lastValueFrom(interceptor.intercept(ctx(req), { handle: () => of(1) }));
    expect(gdpr.logAudit).not.toHaveBeenCalled();
  });
});
