import { describe, it, expect } from '@jest/globals';
import * as crypto from 'crypto';
import { verifyShopifyHmac } from './shopify-hmac';

const raw = Buffer.from('{"id":1,  "email":"a@b.c"}'); // odd spacing: JSON.stringify(body) would differ
const sig = (s: string, b = raw) => crypto.createHmac('sha256', s).update(b).digest('base64');

describe('verifyShopifyHmac', () => {
  it('accepts the raw-body signature with the tenant secret', () => {
    expect(verifyShopifyHmac(raw, sig('tenant'), ['tenant', 'global'])).toBe(true);
  });
  it('falls back to another candidate secret', () => {
    expect(verifyShopifyHmac(raw, sig('global'), ['tenant', 'global'])).toBe(true);
  });
  it('rejects wrong secret, tampered body, missing inputs', () => {
    expect(verifyShopifyHmac(raw, sig('other'), ['tenant'])).toBe(false);
    expect(verifyShopifyHmac(Buffer.from('{}'), sig('tenant'), ['tenant'])).toBe(false);
    expect(verifyShopifyHmac(undefined, sig('tenant'), ['tenant'])).toBe(false);
    expect(verifyShopifyHmac(raw, undefined, ['tenant'])).toBe(false);
    expect(verifyShopifyHmac(raw, 'zz', ['tenant'])).toBe(false);
    expect(verifyShopifyHmac(raw, sig('tenant'), [undefined, ''])).toBe(false);
  });
});
