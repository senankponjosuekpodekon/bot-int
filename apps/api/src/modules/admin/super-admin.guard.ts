import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import type { Request } from 'express';;
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User, UserRole } from '../auth/user.entity';
import { ACCESS_COOKIE, readCookie } from '../auth/auth-cookies';

@Injectable()
export class SuperAdminGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const authHeader = request.headers['authorization'];
    const token = authHeader?.startsWith('Bearer ')
      ? authHeader.split(' ')[1]
      : readCookie(request, ACCESS_COOKIE);

    if (!token) {
      throw new UnauthorizedException('Missing or invalid token');
    }

    try {
      const payload = this.jwtService.verify(token, {
        secret: this.config.get('JWT_SECRET'),
        algorithms: ['HS256'],
      });

      const user = await this.userRepo.findOne({ where: { id: payload.sub } });
      if (!user || !user.isActive) {
        throw new UnauthorizedException('User not found or inactive');
      }

      // Same session binding as JwtStrategy: platform administration must not stay reachable
      // with a token whose session was revoked. Legacy tokens without `sid` expire within 1h.
      if (payload.sid) {
        const rows = await this.userRepo.manager.query(
          `SELECT 1 AS ok FROM sessions WHERE "tokenId" = $1 AND "userId" = $2 AND "expiresAt" > now() LIMIT 1`,
          [payload.sid, user.id],
        );
        if (!rows.length) throw new UnauthorizedException('Session revoked');
      }

      if (user.role !== UserRole.SUPER_ADMIN) {
        throw new ForbiddenException('Super admin access required');
      }

      (request as any).user = {
        id: user.id,
        tenantId: user.tenantId,
        role: user.role,
        email: user.email,
        name: user.name,
      };

      return true;
    } catch (err) {
      if (err instanceof ForbiddenException) throw err;
      throw new UnauthorizedException('Invalid or expired token');
    }
  }
}
