import * as crypto from 'crypto';

/**
 * Verifies a Stripe-Signature header against the RAW request body.
 * - the raw bytes are required (re-serialising parsed JSON never matches Stripe's signature)
 * - every `v1=` candidate is checked (Stripe sends several while a secret is being rolled)
 * - timestamp tolerance applies in both directions
 */
export function verifyStripeSignature(
  rawBody: Buffer | undefined,
  header: string,
  secret: string,
  toleranceSec = 300,
  nowMs = Date.now(),
): any {
  if (!rawBody || !Buffer.isBuffer(rawBody)) throw new Error('Raw body unavailable');

  let timestamp = '';
  const candidates: string[] = [];
  for (const part of header.split(',')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === 't') timestamp = v;
    else if (k === 'v1') candidates.push(v);
  }
  if (!/^\d{1,12}$/.test(timestamp) || candidates.length === 0) {
    throw new Error('Invalid signature header');
  }

  const expected = crypto
    .createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`), rawBody]))
    .digest();

  const ok = candidates.some((c) => {
    if (!/^[0-9a-f]{64}$/i.test(c)) return false;
    return crypto.timingSafeEqual(Buffer.from(c, 'hex'), expected);
  });
  if (!ok) throw new Error('Invalid signature');

  if (Math.abs(Math.floor(nowMs / 1000) - parseInt(timestamp, 10)) > toleranceSec) {
    throw new Error('Timestamp outside tolerance');
  }
  return JSON.parse(rawBody.toString('utf8'));
}
