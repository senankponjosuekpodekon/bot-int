import type { CookieOptions, Request, Response, NextFunction } from 'express';

export const ACCESS_COOKIE = 'stiamond_access';
export const REFRESH_COOKIE = 'stiamond_refresh';
/** Header the web app sends; its presence also acts as the CSRF token (custom headers force a CORS preflight). */
export const AUTH_MODE_HEADER = 'x-auth-mode';

/** '15m' | '1h' | '7d' | '3600' (seconds) -> milliseconds. */
export function durationToMs(v: string | number | undefined, fallbackMs: number): number {
  if (typeof v === 'number') return v * 1000;
  const m = /^(\d+)\s*([smhd]?)$/i.exec(String(v ?? '').trim());
  if (!m) return fallbackMs;
  const n = Number(m[1]);
  const unit = (m[2] || 's').toLowerCase();
  return n * { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit as 's'];
}

/**
 * Cookie attributes. The API (VPS) and the web app (Vercel) must be SAME-SITE for SameSite=Lax to work, e.g.
 * api.stiamond.net + agents.stiamond.net with AUTH_COOKIE_DOMAIN=.stiamond.net.
 * Only if they are on different sites set AUTH_COOKIE_SAMESITE=none (HTTPS required).
 */
export function cookieOptions(path: string, maxAgeMs: number, env: NodeJS.ProcessEnv = process.env): CookieOptions {
  const sameSiteRaw = (env.AUTH_COOKIE_SAMESITE || 'lax').toLowerCase();
  const sameSite = (['lax', 'strict', 'none'].includes(sameSiteRaw) ? sameSiteRaw : 'lax') as 'lax' | 'strict' | 'none';
  const secure = env.NODE_ENV === 'production' || sameSite === 'none';
  const opts: CookieOptions = { httpOnly: true, secure, sameSite, path, maxAge: maxAgeMs };
  if (env.AUTH_COOKIE_DOMAIN) opts.domain = env.AUTH_COOKIE_DOMAIN;
  return opts;
}

export function readCookie(req: Pick<Request, 'headers'>, name: string): string | undefined {
  const header = req.headers?.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export const isCookieMode = (req: Pick<Request, 'headers'>) =>
  String(req.headers?.[AUTH_MODE_HEADER] ?? '').toLowerCase() === 'cookie';

export function setAuthCookies(
  res: Response,
  tokens: { access_token?: string; refresh_token?: string },
  env: NodeJS.ProcessEnv = process.env,
) {
  const accessMs = durationToMs(env.JWT_EXPIRES_IN || '1h', 3_600_000);
  const refreshMs = Number(env.REFRESH_TOKEN_TTL_MINUTES || 60 * 24 * 7) * 60_000;
  if (tokens.access_token) res.cookie(ACCESS_COOKIE, tokens.access_token, cookieOptions('/', accessMs, env));
  if (tokens.refresh_token) res.cookie(REFRESH_COOKIE, tokens.refresh_token, cookieOptions('/api/auth', refreshMs, env));
}

export function clearAuthCookies(res: Response, env: NodeJS.ProcessEnv = process.env) {
  res.clearCookie(ACCESS_COOKIE, cookieOptions('/', 0, env));
  res.clearCookie(REFRESH_COOKIE, cookieOptions('/api/auth', 0, env));
}

/**
 * CSRF defence for cookie-authenticated requests: a state-changing request that carries our auth cookie but
 * no Authorization header must also carry `X-Auth-Mode: cookie`. Browsers cannot add a custom header to a
 * cross-site form/fetch without a CORS preflight, which the origin allow-list rejects.
 */
export function csrfGuard(req: Request, res: Response, next: NextFunction) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
  if (req.headers.authorization) return next();
  const hasCookie = !!readCookie(req, ACCESS_COOKIE) || !!readCookie(req, REFRESH_COOKIE);
  if (hasCookie && !isCookieMode(req)) {
    return res.status(403).json({ statusCode: 403, message: 'Missing CSRF header' });
  }
  return next();
}
