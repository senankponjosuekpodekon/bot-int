import * as crypto from 'crypto';
import { verifyStripeSignature } from './stripe-signature';

const secret = 'whsec_test';
const body = Buffer.from(JSON.stringify({ id: 'evt_1', type: 'x' }));
const sign = (t: number, b = body, s = secret) =>
  crypto.createHmac('sha256', s).update(`${t}.${b.toString()}`).digest('hex');
const now = 1_700_000_000_000;
const t = Math.floor(now / 1000);

describe('verifyStripeSignature', () => {
  it('accepts a valid signature', () => {
    expect(verifyStripeSignature(body, `t=${t},v1=${sign(t)}`, secret, 300, now).id).toBe('evt_1');
  });
  it('accepts when one of several v1 matches', () => {
    expect(verifyStripeSignature(body, `t=${t},v1=${'a'.repeat(64)},v1=${sign(t)}`, secret, 300, now)).toBeDefined();
  });
  it('rejects bad signature, wrong secret, tampered body', () => {
    expect(() => verifyStripeSignature(body, `t=${t},v1=${'0'.repeat(64)}`, secret, 300, now)).toThrow();
    expect(() => verifyStripeSignature(body, `t=${t},v1=${sign(t, body, 'other')}`, secret, 300, now)).toThrow();
    expect(() => verifyStripeSignature(Buffer.from('{}'), `t=${t},v1=${sign(t)}`, secret, 300, now)).toThrow();
  });
  it('rejects stale and future timestamps', () => {
    expect(() => verifyStripeSignature(body, `t=${t - 301},v1=${sign(t - 301)}`, secret, 300, now)).toThrow(/tolerance/);
    expect(() => verifyStripeSignature(body, `t=${t + 301},v1=${sign(t + 301)}`, secret, 300, now)).toThrow(/tolerance/);
  });
  it('requires the raw body and a well-formed header', () => {
    expect(() => verifyStripeSignature(undefined, `t=${t},v1=${sign(t)}`, secret, 300, now)).toThrow(/Raw body/);
    expect(() => verifyStripeSignature(body, 'garbage', secret, 300, now)).toThrow();
    expect(() => verifyStripeSignature(body, `t=abc,v1=${sign(t)}`, secret, 300, now)).toThrow();
  });
});
