import { BadRequestException } from '@nestjs/common';
import { promises as dns } from 'dns';
import { isIP } from 'net';

const PRIVATE_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'instance-data',
  '169.254.169.254',
  'metadata',
]);

const PRIVATE_HOSTNAME_RE = /\.(internal|local|lan|home|corp|intranet|localhost)$/i;

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  return (
    a === 0 || // "this" network
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) || // IETF protocol assignments
    (a === 192 && b === 0 && c === 2) || // TEST-NET-1
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast + reserved + broadcast
  );
}

/** Expand any textual IPv6 form (incl. embedded dotted IPv4) into 8 16-bit groups, or null. */
function parseIpv6(ip: string): number[] | null {
  let s = ip.toLowerCase().split('%')[0]; // drop zone id
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const o = dotted[1].split('.').map(Number);
    if (o.length !== 4 || o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    s = s.slice(0, -dotted[1].length) + ((o[0] << 8) | o[1]).toString(16) + ':' + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const groups = [...head, ...(halves.length === 2 ? Array(missing).fill('0') : []), ...tail];
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return nums.some(Number.isNaN) ? null : nums;
}

function v4FromGroups(hi: number, lo: number): string {
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

function isPrivateIpv6(ip: string): boolean {
  const g = parseIpv6(ip);
  if (!g) return true; // unparseable → unsafe
  const allZeroUpTo = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (allZeroUpTo(7) && (g[7] === 0 || g[7] === 1)) return true; // :: and ::1
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::/96): judge the embedded IPv4
  if (allZeroUpTo(5) && (g[5] === 0xffff || g[5] === 0)) return isPrivateIpv4(v4FromGroups(g[6], g[7]));
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPrivateIpv4(v4FromGroups(g[6], g[7]));
  // 6to4 (2002::/16) embeds an IPv4 in groups 1-2
  if (g[0] === 0x2002) return isPrivateIpv4(v4FromGroups(g[1], g[2]));
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  return false;
}

export function isPrivateIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return isPrivateIpv4(ip);
  if (v === 6) return isPrivateIpv6(ip);
  return true; // unparseable → treat as unsafe
}

export function isPrivateHostname(hostname: string): boolean {
  // WHATWG URL keeps IPv6 literals in brackets
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (PRIVATE_HOSTNAMES.has(h) || PRIVATE_HOSTNAME_RE.test(h)) return true;
  if (isIP(h)) return isPrivateIp(h);
  return false;
}

/** True only under Jest, which has no network. Deliberately NOT driven by NODE_ENV (a mis-set NODE_ENV must not disable the guard). */
const underJest = (): boolean => process.env.JEST_WORKER_ID !== undefined;

/** Resolve EVERY address of a host and reject if any one of them is private. */
export async function assertHostResolvesPublic(hostname: string, fieldName = 'url'): Promise<void> {
  if (underJest()) return;
  const host = hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new BadRequestException(`${fieldName} points to a private/internal address`);
    return;
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    throw new BadRequestException(`${fieldName} hostname cannot be resolved`);
  }
  if (!addresses.length || addresses.some((a) => isPrivateIp(a.address))) {
    throw new BadRequestException(`${fieldName} resolves to a private/internal address`);
  }
}

/**
 * Validates that a user-supplied URL is safe to fetch server-side: http(s) only, no
 * private/loopback/link-local hostnames, and no private IP among ALL resolved addresses.
 * This is a fail-fast check; the connect-time guard in safe-http.ts is what defeats DNS rebinding.
 */
export async function assertPublicHttpUrl(rawUrl: string, fieldName = 'url'): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BadRequestException(`Invalid ${fieldName}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadRequestException(`${fieldName} must be http(s)`);
  }
  if (isPrivateHostname(url.hostname)) {
    throw new BadRequestException(`${fieldName} points to a private/internal address`);
  }
  await assertHostResolvesPublic(url.hostname, fieldName);
  return url;
}
