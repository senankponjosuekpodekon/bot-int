import { isIP } from 'net';

/**
 * Truncate an IP address before it is stored (GDPR data minimisation): IPv4 loses its last octet
 * (/24), IPv6 keeps only the first 48 bits (/48). Coarse enough to stop identifying a household,
 * precise enough for abuse analysis. Returns undefined for empty/invalid input.
 */
export function anonymizeIp(ip?: string | null): string | undefined {
  if (!ip) return undefined;
  let value = ip.trim();
  // IPv4-mapped IPv6 (::ffff:1.2.3.4) is an IPv4 address in disguise
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) value = mapped[1];
  const kind = isIP(value);
  if (kind === 4) {
    const o = value.split('.');
    return `${o[0]}.${o[1]}.${o[2]}.0`;
  }
  if (kind === 6) {
    const groups = value.split('::')[0].split(':').filter(Boolean);
    // keep the first three groups (48 bits); anything shorter is padded by the "::"
    const head = [...groups.slice(0, 3)];
    while (head.length < 3) head.push('0');
    return `${head.join(':')}::`;
  }
  return undefined;
}
