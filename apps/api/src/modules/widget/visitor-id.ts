import { BadRequestException } from '@nestjs/common';

/**
 * Visitor ids with these prefixes are minted server-side for external channels
 * (WhatsApp/SMS/email/...) from phone numbers or addresses. A public web visitor
 * must never be able to present one: it would grant read/continue access to that
 * customer's conversation.
 */
const RESERVED_PREFIX = /^(whatsapp|sms|email|telegram|instagram|messenger|api)_/i;

export function assertPublicVisitorId(visitorId: unknown): string {
  if (typeof visitorId !== 'string' || !visitorId.trim() || visitorId.length > 128) {
    throw new BadRequestException('Invalid visitorId');
  }
  if (RESERVED_PREFIX.test(visitorId)) {
    throw new BadRequestException('Invalid visitorId');
  }
  return visitorId;
}
