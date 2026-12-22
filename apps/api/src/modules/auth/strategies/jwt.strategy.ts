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

  async validate(payload: { sub: string; tenantId: string; role?: string }) {
    const user = await this.userRepo.findOne({ where: { id: payload.sub } });
    if (!user || !user.isActive) throw new UnauthorizedException();
    if (!(await this.isTenantActive(user.tenantId))) throw new UnauthorizedException('Tenant suspended');
    return {
      ...user,
      role: user.role,
    };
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
