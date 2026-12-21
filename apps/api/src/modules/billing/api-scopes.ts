import { SetMetadata } from '@nestjs/common';

export const API_SCOPES = ['chat:send', 'chat:history', 'agents:read', 'webhooks:manage'] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export const API_SCOPES_KEY = 'api_scopes';
/** Declares which API-key scopes a route needs (all of them). */
export const ApiScopes = (...scopes: ApiScope[]) => SetMetadata(API_SCOPES_KEY, scopes);

/** `*` grants everything; otherwise every required scope must be present. */
export function hasScopes(granted: string[] | undefined, required: readonly string[]): boolean {
  if (required.length === 0) return true;
  const g = granted ?? [];
  if (g.includes('*')) return true;
  return required.every((r) => g.includes(r));
}
