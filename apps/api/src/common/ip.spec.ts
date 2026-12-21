import { describe, it, expect } from '@jest/globals';
import { anonymizeIp } from './ip';

describe('anonymizeIp', () => {
  it('zeroes the last IPv4 octet', () => expect(anonymizeIp('203.0.113.77')).toBe('203.0.113.0'));
  it('treats IPv4-mapped IPv6 as IPv4', () => expect(anonymizeIp('::ffff:203.0.113.77')).toBe('203.0.113.0'));
  it('keeps only the /48 of an IPv6 address', () => expect(anonymizeIp('2001:db8:abcd:12:1:2:3:4')).toBe('2001:db8:abcd::'));
  it('handles compressed IPv6', () => expect(anonymizeIp('2001:db8::1')).toBe('2001:db8:0::'));
  it.each([undefined, null, '', 'garbage', '999.1.1.1'])('returns undefined for %p', (v) => expect(anonymizeIp(v as any)).toBeUndefined());
});
