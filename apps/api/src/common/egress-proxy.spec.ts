import { jest, describe, it, expect, afterAll } from '@jest/globals';
import { connect } from 'net';

const { createEgressProxy } = await import('./egress-proxy');

let server: any;
let port: number;

beforeAll(async () => {
  server = createEgressProxy();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});

afterAll(() => server?.close());

/** Send a raw proxy request, return the first response line. */
function proxyRequest(raw: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = connect(port, '127.0.0.1', () => sock.write(raw));
    let data = '';
    sock.on('data', (c) => {
      data += c.toString('latin1');
      resolve(data.split('\r\n', 1)[0]);
      sock.destroy();
    });
    sock.on('error', reject);
    setTimeout(() => reject(new Error('timeout — no proxy response')), 5000).unref();
  });
}

describe('egress proxy', () => {
  it('refuses CONNECT to a loopback target', async () => {
    const line = await proxyRequest('CONNECT 127.0.0.1:5432 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
    expect(line).toContain('403');
  });

  it('refuses CONNECT to cloud metadata', async () => {
    const line = await proxyRequest('CONNECT 169.254.169.254:80 HTTP/1.1\r\nHost: x\r\n\r\n');
    expect(line).toContain('403');
  });

  it('refuses CONNECT to private hostnames', async () => {
    const line = await proxyRequest('CONNECT metadata.google.internal:443 HTTP/1.1\r\nHost: x\r\n\r\n');
    expect(line).toContain('403');
  });

  it('refuses plain-HTTP proxying to private ranges', async () => {
    const line = await proxyRequest('GET http://192.168.1.1/admin HTTP/1.1\r\nHost: 192.168.1.1\r\n\r\n');
    expect(line).toContain('403');
  });

  it('refuses IPv6 loopback in brackets', async () => {
    const line = await proxyRequest('CONNECT [::1]:5432 HTTP/1.1\r\nHost: x\r\n\r\n');
    expect(line).toContain('403');
  });

  it('rejects malformed requests', async () => {
    const line = await proxyRequest('GARBAGE nonsense\r\n\r\n');
    expect(line).toContain('400');
  });
});
