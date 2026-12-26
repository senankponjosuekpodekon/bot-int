import { createServer, Server, Socket } from 'net';
import { promises as dns } from 'dns';
import { isIP } from 'net';
import { isPrivateHostname, isPrivateIp } from './ssrf-guard';
import { Logger } from '@nestjs/common';

const logger = new Logger('EgressProxy');

/**
 * Local forward proxy (loopback only) through which headless Chromium sends all its traffic.
 *
 * The SSRF problem with Chromium: request interception can check a hostname's DNS answer, but the
 * browser then re-resolves and connects itself, so a rebinding attacker flips the answer between the
 * check and the connect. Routing through this proxy removes the race: the proxy resolves the host
 * itself, rejects any private address and — crucially — connects to the very IP it validated, so the
 * validation IS the connect decision.
 */
const MAX_HEADER_BYTES = 64 * 1024;

interface Target {
  host: string;
  port: number;
}

function parseTarget(raw: string): Target | null {
  try {
    // CONNECT gives "host:port"; forward-proxy HTTP gives an absolute URI
    if (raw.includes('://')) {
      const u = new URL(raw);
      return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80) };
    }
    const idx = raw.lastIndexOf(':');
    if (idx < 0) return null;
    return { host: raw.slice(0, idx).replace(/^\[|\]$/g, ''), port: Number(raw.slice(idx + 1)) || 80 };
  } catch {
    return null;
  }
}

/**
 * Resolve the host and pick an address to dial. Throws unless EVERY resolved address is public;
 * the returned IP is the one the proxy connects to, so DNS rebinding cannot redirect the connection
 * after validation. Literal IPs skip DNS entirely, which is why isPrivateHostname is checked first.
 */
async function validatedAddresses(host: string): Promise<string[]> {
  if (!host || isPrivateHostname(host)) throw new Error('private/internal host');
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new Error('private/internal address');
    return [host];
  }
  const addresses = await dns.lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => isPrivateIp(a.address))) {
    throw new Error('resolves to a private/internal address');
  }
  // Every validated address is a connect candidate: the first one being unreachable must not
  // fail the request when a later address works.
  return [...new Set(addresses.map((a) => a.address))];
}

/** Connect to the first reachable candidate, with a FRESH socket per attempt (a socket that
 * failed to connect is dead — reissuing connect() on it either throws or never fires, and the
 * listeners of every failed attempt would each start the forwarding twice). */
function connectUpstream(port: number, ips: string[], onConnect: (upstream: Socket) => void, onFail: () => void): void {
  const tryNext = (idx: number) => {
    if (idx >= ips.length) return onFail();
    const upstream = new Socket();
    upstream.setTimeout(30_000, () => {
      upstream.destroy();
      tryNext(idx + 1);
    });
    upstream.once('error', () => tryNext(idx + 1));
    upstream.connect(port, ips[idx], () => {
      upstream.removeAllListeners('error');
      upstream.setTimeout(0);
      onConnect(upstream);
    });
  };
  tryNext(0);
}

function refuse(client: Socket, statusLine: string) {
  try {
    client.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => client.destroy());
  } catch {
    client.destroy();
  }
}

async function tunnel(client: Socket, target: Target, head: Buffer, firstResponse: string): Promise<void> {
  if (!Number.isInteger(target.port) || target.port <= 0 || target.port > 65535) {
    return refuse(client, '400 Bad Request');
  }
  let ips: string[];
  try {
    ips = await validatedAddresses(target.host);
  } catch (err: any) {
    logger.warn(`Egress blocked: ${target.host}:${target.port} (${err?.message})`);
    return refuse(client, '403 Forbidden');
  }

  let upstream: Socket | null = null;
  const fail = () => {
    upstream?.destroy();
    client.destroy();
  };
  client.once('error', () => upstream?.destroy());
  client.once('close', () => upstream?.destroy());

  connectUpstream(target.port, ips, (connected) => {
    // The browser may have hung up while we were dialing: piping into a dead client would leave
    // the upstream open and idle forever (its inactivity timeout is cleared on connect).
    if (client.destroyed) {
      connected.destroy();
      return;
    }
    upstream = connected;
    upstream.once('error', fail);
    if (firstResponse) client.write(firstResponse);
    if (head.length) upstream.write(head);
    client.pipe(upstream).pipe(client);
  }, fail);
}

/** Read until end-of-headers or cap; hands the parse to `handle`. */
function readHeaders(client: Socket, handle: (headerBlock: Buffer, rest: Buffer) => void) {
  let buf = Buffer.alloc(0);
  const onData = (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    const end = buf.indexOf('\r\n\r\n');
    if (end >= 0) {
      client.removeListener('data', onData);
      // The socket is in flowing mode from our 'data' listener: without a reader every body byte
      // arriving before piping starts is silently dropped. Pausing holds them; pipe() resumes.
      client.pause();
      handle(buf.subarray(0, end + 4), buf.subarray(end + 4));
    } else if (buf.length > MAX_HEADER_BYTES) {
      client.removeListener('data', onData);
      refuse(client, '431 Request Header Fields Too Large');
    }
  };
  client.on('data', onData);
}

export function createEgressProxy(): Server {
  return createServer((client) => {
    client.once('error', () => client.destroy());
    readHeaders(client, (headerBlock, rest) => {
      const firstLine = headerBlock.toString('latin1').split('\r\n', 1)[0];
      const connectMatch = /^CONNECT\s+(\S+)\s+HTTP\/1\.[01]$/i.exec(firstLine);
      if (connectMatch) {
        const target = parseTarget(connectMatch[1]);
        if (!target) return refuse(client, '400 Bad Request');
        // `rest` may hold already-pipelined TLS bytes: they must reach the upstream
        void tunnel(client, target, rest, 'HTTP/1.1 200 Connection Established\r\n\r\n');
        return;
      }

      // Plain HTTP forward proxying: absolute-form request line rewritten to origin-form
      const m = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(https?:\/\/\S+)\s+HTTP\/1\.[01]$/i.exec(firstLine);
      if (!m) return refuse(client, '400 Bad Request');
      const target = parseTarget(m[2]);
      if (!target) return refuse(client, '400 Bad Request');
      let path = '/';
      try {
        const u = new URL(m[2]);
        path = u.pathname + u.search;
      } catch {
        return refuse(client, '400 Bad Request');
      }
      // Function replacer: a URL containing `$&` or other $-patterns must not be expanded
      const rewritten = Buffer.from(
        headerBlock.toString('latin1').replace(firstLine, () => `${m[1].toUpperCase()} ${path} HTTP/1.1`),
        'latin1',
      );
      // The rewritten header block is the first thing the upstream receives, then the rest of the body bytes
      void tunnelHttp(client, target, Buffer.concat([rewritten, rest]));
    });
  });
}

async function tunnelHttp(client: Socket, target: Target, start: Buffer): Promise<void> {
  if (!Number.isInteger(target.port) || target.port <= 0 || target.port > 65535) {
    return refuse(client, '400 Bad Request');
  }
  let ips: string[];
  try {
    ips = await validatedAddresses(target.host);
  } catch (err: any) {
    logger.warn(`Egress blocked: ${target.host}:${target.port} (${err?.message})`);
    return refuse(client, '403 Forbidden');
  }
  let upstream: Socket | null = null;
  const fail = () => {
    upstream?.destroy();
    client.destroy();
  };
  client.once('error', () => upstream?.destroy());
  client.once('close', () => upstream?.destroy());
  connectUpstream(target.port, ips, (connected) => {
    if (client.destroyed) {
      connected.destroy();
      return;
    }
    upstream = connected;
    upstream.once('error', fail);
    upstream.write(start);
    client.pipe(upstream).pipe(client);
  }, fail);
}

let sharedPort: Promise<number> | null = null;

/** Loopback-only proxy shared by every Chromium launch in the process. */
export function getEgressProxyPort(): Promise<number> {
  if (!sharedPort) {
    sharedPort = new Promise((resolve, reject) => {
      const server = createEgressProxy();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') resolve(addr.port);
        else reject(new Error('egress proxy has no address'));
      });
      // Never let the proxy keep the event loop alive on shutdown
      server.unref();
    });
  }
  return sharedPort;
}
