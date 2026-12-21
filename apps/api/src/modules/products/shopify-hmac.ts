import * as crypto from 'crypto';

/** Verifies X-Shopify-Hmac-Sha256 (base64 HMAC-SHA256 of the RAW body) against any candidate secret. */
export function verifyShopifyHmac(
  rawBody: Buffer | undefined,
  header: string | undefined,
  secrets: Array<string | undefined | null>,
): boolean {
  if (!rawBody || !Buffer.isBuffer(rawBody) || !header) return false;
  let provided: Buffer;
  try {
    provided = Buffer.from(header, 'base64');
  } catch {
    return false;
  }
  if (provided.length !== 32) return false;
  return secrets
    .filter((s): s is string => !!s)
    .some((secret) => {
      const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
      return crypto.timingSafeEqual(provided, expected);
    });
}
