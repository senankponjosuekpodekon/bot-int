import { describe, it, expect, jest } from '@jest/globals';
import { cookieOptions, csrfGuard, durationToMs, readCookie } from './auth-cookies';

const req = (method: string, headers: Record<string, string> = {}) => ({ method, headers }) as any;
const run = (r: any) => {
  const next = jest.fn();
  const json = jest.fn();
  const res: any = { status: jest.fn(() => ({ json })) };
  csrfGuard(r, res, next as any);
  return { next, status: res.status, json };
};

describe('durationToMs', () => {
  it('parses units and falls back', () => {
    expect(durationToMs('15m', 1)).toBe(900_000);
    expect(durationToMs('1h', 1)).toBe(3_600_000);
    expect(durationToMs('7d', 1)).toBe(604_800_000);
    expect(durationToMs('3600', 1)).toBe(3_600_000);
    expect(durationToMs('weird', 42)).toBe(42);
  });
});

describe('cookieOptions', () => {
  it('is httpOnly, lax by default, secure in production, honours domain', () => {
    const o = cookieOptions('/', 1000, { NODE_ENV: 'production', AUTH_COOKIE_DOMAIN: '.stiamond.net' } as any);
    expect(o).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', domain: '.stiamond.net', path: '/' });
  });
  it('SameSite=None forces Secure; invalid values fall back to lax', () => {
    expect(cookieOptions('/', 1, { AUTH_COOKIE_SAMESITE: 'none' } as any)).toMatchObject({ sameSite: 'none', secure: true });
    expect(cookieOptions('/', 1, { AUTH_COOKIE_SAMESITE: 'x' } as any).sameSite).toBe('lax');
  });
});

describe('readCookie', () => {
  it('reads and decodes a named cookie', () => {
    expect(readCookie({ headers: { cookie: 'a=1; stiamond_access=ab%2Bc; z=9' } } as any, 'stiamond_access')).toBe('ab+c');
    expect(readCookie({ headers: {} } as any, 'x')).toBeUndefined();
    expect(readCookie({ headers: { cookie: 'xstiamond_access=1' } } as any, 'stiamond_access')).toBeUndefined();
  });
});

describe('csrfGuard', () => {
  const cookie = { cookie: 'stiamond_access=tok' };
  it('lets safe methods, bearer requests and cookie-less requests through', () => {
    expect(run(req('GET', cookie)).next).toHaveBeenCalled();
    expect(run(req('POST', { ...cookie, authorization: 'Bearer x' })).next).toHaveBeenCalled();
    expect(run(req('POST')).next).toHaveBeenCalled();
  });
  it('blocks cookie-authenticated mutations without the header', () => {
    const r = run(req('POST', cookie));
    expect(r.next).not.toHaveBeenCalled();
    expect(r.status).toHaveBeenCalledWith(403);
    expect(run(req('DELETE', { cookie: 'stiamond_refresh=t' })).status).toHaveBeenCalledWith(403);
  });
  it('allows them with X-Auth-Mode: cookie', () => {
    expect(run(req('POST', { ...cookie, 'x-auth-mode': 'cookie' })).next).toHaveBeenCalled();
  });
});
