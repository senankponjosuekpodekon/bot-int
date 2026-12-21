import { describe, it, expect } from '@jest/globals';
import { isPrivateIp, isPrivateHostname, assertPublicHttpUrl } from './ssrf-guard';
import { safeLookup } from './safe-http';

describe('isPrivateIp', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.254', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.2.5',
    '::1', '::', 'fe80::1', 'febf::1', 'fec0::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '2001:db8::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:172.16.0.1', '::ffff:ac10:1', '::ffff:a9fe:a9fe',
    '64:ff9b::7f00:1', '2002:7f00:1::1', '0:0:0:0:0:ffff:10.0.0.1',
  ])('blocks %s', (ip) => expect(isPrivateIp(ip)).toBe(true));

  it.each(['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.15.0.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])(
    'allows public %s',
    (ip) => expect(isPrivateIp(ip)).toBe(false),
  );

  it('treats unparseable input as unsafe', () => {
    expect(isPrivateIp('not-an-ip')).toBe(true);
  });
});

describe('isPrivateHostname', () => {
  it.each(['localhost', 'LOCALHOST.', 'metadata.google.internal', 'db.internal', 'printer.local', 'a.localhost', '[::1]', '[::ffff:7f00:1]', '2130706433'.length ? '127.0.0.1' : ''])(
    'blocks %s',
    (h) => expect(isPrivateHostname(h)).toBe(true),
  );
  it('allows a normal hostname', () => expect(isPrivateHostname('example.com')).toBe(false));
});

describe('assertPublicHttpUrl', () => {
  it.each(['ftp://example.com', 'file:///etc/passwd', 'javascript:alert(1)', 'http://[::1]/', 'http://[::ffff:7f00:1]/', 'http://169.254.169.254/latest/meta-data', 'http://0x7f.1/', 'http://2130706433/'])(
    'rejects %s',
    async (u) => expect(assertPublicHttpUrl(u)).rejects.toThrow(),
  );
  it('accepts a public https URL (DNS is skipped under Jest)', async () => {
    await expect(assertPublicHttpUrl('https://example.com/page')).resolves.toBeInstanceOf(URL);
  });
});

describe('safeLookup (connect-time guard against DNS rebinding)', () => {
  const lookup = (host: string, opts: any = {}) =>
    new Promise<any>((resolve) => safeLookup(host, opts, (err: any, a: any, f: any) => resolve({ err, a, f })));

  it('refuses a hostname that resolves to loopback (localhost)', async () => {
    const r = await lookup('localhost');
    expect(r.err?.message).toMatch(/SSRF guard/);
  });
  it('refuses with all:true too (Node autoSelectFamily path)', async () => {
    const r = await lookup('localhost', { all: true });
    expect(r.err?.message).toMatch(/SSRF guard/);
  });
});

describe('safeHttp client', () => {
  it('refuses loopback / metadata / non-http targets before any connection', async () => {
    const { safeHttp } = await import('./safe-http');
    for (const url of ['http://127.0.0.1:9/', 'http://[::1]:9/', 'http://169.254.169.254/latest', 'file:///etc/passwd']) {
      await expect(safeHttp.get(url, { timeout: 500 })).rejects.toThrow(/SSRF guard/);
    }
  });
});
