import { describe, it, expect } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiKeyGuard } from './api-key.guard';
import { MemoryRateLimitStorage } from './rate-limit.storage';
import { hasScopes, ApiScopes } from './api-scopes';

describe('hasScopes', () => {
  it('requires every scope, supports *', () => {
    expect(hasScopes(['chat:send'], ['chat:send'])).toBe(true);
    expect(hasScopes(['chat:send'], ['chat:send', 'agents:read'])).toBe(false);
    expect(hasScopes(['*'], ['webhooks:manage'])).toBe(true);
    expect(hasScopes(undefined, ['chat:send'])).toBe(false);
    expect(hasScopes([], [])).toBe(true);
  });
});

describe('ApiKeyGuard scope enforcement', () => {
  class Ctl { @ApiScopes('webhooks:manage') hook() {} @ApiScopes('chat:send') send() {} }
  const make = (scopes: string[]) => {
    const svc: any = {
      validate: async () => ({ id: 'k', tenantId: 't', scopes }),
      checkApiAccess: async () => true,
    };
    return new ApiKeyGuard(svc, new MemoryRateLimitStorage(), new Reflector());
  };
  const ctx = (handler: any) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: 'Bearer stia_x' } }) }),
      getHandler: () => handler,
      getClass: () => Ctl,
    }) as any;

  it('rejects a key without the route scope', async () => {
    await expect(make(['chat:send']).canActivate(ctx(Ctl.prototype.hook))).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('accepts a key with the route scope', async () => {
    await expect(make(['chat:send']).canActivate(ctx(Ctl.prototype.send))).resolves.toBe(true);
  });
});
