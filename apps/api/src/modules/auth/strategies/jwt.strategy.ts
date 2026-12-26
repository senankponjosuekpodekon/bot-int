import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../user.entity';
import { ACCESS_COOKIE, readCookie } from '../auth-cookies';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        ExtractJwt.fromAuthHeaderAsBearerToken(),
        (req: any) => readCookie(req, ACCESS_COOKIE) ?? null,
      ]),
      algorithms: ['HS256'],
      secretOrKey: config.get<string>('JWT_SECRET') || (process.env.NODE_ENV !== 'production' ? 'dev_only_secret_change_me' : (() => { throw new Error('JWT_SECRET env var is required in production'); })()),
    });
  }

  async validate(payload: { sub: string; tenantId: string; role?: string; sid?: string }) {
    const user = await this.userRepo.findOne({ where: { id: payload.sub } });
    if (!user || !user.isActive) throw new UnauthorizedException();
    if (!(await this.isTenantActive(user.tenantId))) throw new UnauthorizedException('Tenant suspended');
    // Tokens minted after session binding carry the session's tokenId: a revoked session must
    // reject them immediately instead of letting them live until expiry. Tokens without `sid`
    // were issued before the switch — they expire within JWT_EXPIRES_IN anyway, so let them die
    // naturally rather than logging every user out at deploy time.
    if (payload.sid && !(await this.isSessionActive(payload.sid, user.id))) {
      throw new UnauthorizedException('Session revoked');
    }
    return {
      ...user,
      role: user.role,
    };
  }

  // One cheap indexed lookup per request would be acceptable, but revocation tolerance of a few
  // seconds (vs 1h before) lets us cache negative AND positive hits briefly without weakening the
  // guarantee in any meaningful way.
  private readonly sessionCache = new Map<string, { active: boolean; at: number }>();

  private async isSessionActive(tokenId: string, userId: string): Promise<boolean> {
    const key = `${userId}:${tokenId}`;
    const hit = this.sessionCache.get(key);
    if (hit && Date.now() - hit.at < 10_000) return hit.active;
    const rows = await this.userRepo.manager.query(
      `SELECT 1 AS ok FROM sessions WHERE "tokenId" = $1 AND "userId" = $2 AND "expiresAt" > now() LIMIT 1`,
      [tokenId, userId],
    );
    const active = rows.length > 0;
    this.sessionCache.set(key, { active, at: Date.now() });
    if (this.sessionCache.size > 5000) this.sessionCache.clear();
    return active;
  }

  // A suspended tenant's tokens must stop working. Cached for a few seconds so this is not an
  // extra query on every request.
  private readonly tenantCache = new Map<string, { active: boolean; at: number }>();

  private async isTenantActive(tenantId: string): Promise<boolean> {
    const hit = this.tenantCache.get(tenantId);
    if (hit && Date.now() - hit.at < 15_000) return hit.active;
    const rows: Array<{ isActive: boolean }> = await this.userRepo.manager.query(
      `SELECT "isActive" FROM tenants WHERE id = $1`,
      [tenantId],
    );
    const active = rows.length > 0 && rows[0].isActive !== false;
    this.tenantCache.set(tenantId, { active, at: Date.now() });
    if (this.tenantCache.size > 1000) this.tenantCache.clear();
    return active;
  }
}
