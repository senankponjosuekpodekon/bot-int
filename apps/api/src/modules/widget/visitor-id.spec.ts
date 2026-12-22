import { describe, it, expect } from '@jest/globals';
import { assertPublicVisitorId } from './visitor-id';

describe('assertPublicVisitorId', () => {
  it('accepts a normal web visitor id', () => {
    expect(assertPublicVisitorId('v_abc123')).toBe('v_abc123');
  });
  it.each(['whatsapp_22961000000', 'SMS_123', 'email_a@b.co', 'telegram_1', 'instagram_1', 'api_key'])(
    'rejects reserved channel prefix %s',
    (id) => expect(() => assertPublicVisitorId(id)).toThrow(),
  );
  it.each([undefined, null, '', '   ', 42, 'x'.repeat(129)])('rejects invalid value %p', (v) =>
    expect(() => assertPublicVisitorId(v)).toThrow(),
  );
});
