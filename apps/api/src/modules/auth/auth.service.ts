import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  ForbiddenException,
  OnModuleInit,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { User, UserRole } from './user.entity';
import { Tenant } from '../tenants/tenant.entity';
import { TenantsService } from '../tenants/tenants.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshToken } from './refresh-token.entity';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { SessionService } from './session.service';

const normalizeEmail = (email: string): string => (email || '').trim().toLowerCase();

// Hash used to burn the same CPU time when the e-mail is unknown, so response time does not reveal
// whether an account exists.
let dummyHash: Promise<string> | undefined;
const getDummyHash = (): Promise<string> => (dummyHash ??= bcrypt.hash('timing-equalisation-password', 10));

const sha256 = (v: string): string => createHash('sha256').update(v).digest('hex');

@Injectable()
export class AuthService implements OnModuleInit {
  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(RefreshToken)
    private readonly refreshRepo: Repository<RefreshToken>,
    private readonly tenantsService: TenantsService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    private readonly sessionService: SessionService,
    private readonly dataSource: DataSource,
  ) {}

  // Bootstrap: promote the platform owner to super_admin. Set via
  // SUPER_ADMIN_EMAIL — matches an existing user or applies at register time.
  async onModuleInit() {
    const email = this.config.get<string>('SUPER_ADMIN_EMAIL');
    if (!email) return;
    const user = await this.userRepo
      .createQueryBuilder('u')
      .where('LOWER(u.email) = :email', { email: normalizeEmail(email) })
      .getOne();
    if (user && user.role !== UserRole.SUPER_ADMIN) {
      user.role = UserRole.SUPER_ADMIN;
      await this.userRepo.save(user);
    }
  }

  private isSuperAdminEmail(email: string): boolean {
    const configured = this.config.get<string>('SUPER_ADMIN_EMAIL');
    return !!configured && normalizeEmail(configured) === normalizeEmail(email);
  }

  async register(dto: RegisterDto) {
    dto = { ...dto, email: normalizeEmail(dto.email) };
    const existingTenant = await this.tenantsService.findByEmail(dto.email);
    if (existingTenant) throw new ConflictException('Email already registered');

    const hashedPassword = await bcrypt.hash(dto.password, 12);

    // Tenant + owner user must be created atomically — an orphaned tenant with no
    // user would be an unmanageable record that still consumes a unique email.
    const { tenant, user } = await this.dataSource.transaction(async (em) => {
      const tenant = await em.getRepository(Tenant).save(
        em.getRepository(Tenant).create({
          name: dto.companyName,
          email: dto.email,
          language: dto.language,
          timezone: dto.timezone,
          location: dto.location,
        }),
      );
      const user = await em.getRepository(User).save(
        em.getRepository(User).create({
          name: dto.name,
          email: dto.email,
          password: hashedPassword,
          tenantId: tenant.id,
          role: this.isSuperAdminEmail(dto.email) ? UserRole.SUPER_ADMIN : UserRole.ADMIN,
        }),
      );
      return { tenant, user };
    });

    return this.issueTokens(user.id, tenant.id);
  }

  async login(dto: LoginDto) {
    const user = await this.userRepo
      .createQueryBuilder('u')
      .where('LOWER(u.email) = :email', { email: normalizeEmail(dto.email) })
      .getOne();
    // Always run one bcrypt comparison, known user or not (no timing oracle for account existence)
    const valid = await bcrypt.compare(dto.password, user?.password ?? (await getDummyHash()));
    if (!user || !valid) throw new UnauthorizedException('Invalid credentials');
    if (!user.isActive) throw new UnauthorizedException('Invalid credentials');

    return this.issueTokens(user.id, user.tenantId);
  }

  async refresh(dto: RefreshTokenDto) {
    const token = await this.validateRefreshToken(dto.refreshToken);
    await this.revokeToken(token);
    // A deactivated user (or suspended tenant) must not be able to mint new access tokens
    const user = await this.userRepo.findOne({ where: { id: token.userId } });
    if (!user || !user.isActive) throw new ForbiddenException('Account disabled');
    const tenantRows: Array<{ isActive: boolean }> = await this.dataSource.query(
      `SELECT "isActive" FROM tenants WHERE id = $1`,
      [token.tenantId],
    );
    if (!tenantRows.length || tenantRows[0].isActive === false) throw new ForbiddenException('Account disabled');
    return this.issueTokens(token.userId, token.tenantId);
  }

  async logout(dto: RefreshTokenDto) {
    const token = await this.validateRefreshToken(dto.refreshToken);
    await this.revokeToken(token);
    return { success: true };
  }

  private async issueTokens(userId: string, tenantId: string) {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    const expiresIn = this.config.get('JWT_EXPIRES_IN', '1h');
    const refreshTtlMinutes = Number(this.config.get('REFRESH_TOKEN_TTL_MINUTES', 60 * 24 * 7));
    const { tokenId, secret, token: refreshPlain } = this.generateRefreshToken();
    // `sid` binds the access token to the session row created with the refresh token below:
    // revoking the session (logout, rotation, user action) invalidates the access token too.
    const payload = { sub: userId, tenantId, role: user?.role, sid: tokenId };
    // The secret is 384 bits of CSPRNG output: a fast SHA-256 is as safe as bcrypt here, and bcrypt(12)
    // made /auth/refresh an expensive CPU target.
    const hashedToken = `sha256:${sha256(secret)}`;

    const expiresAt = new Date(Date.now() + refreshTtlMinutes * 60 * 1000);
    await this.dataSource.transaction(async (em) => {
      await em.getRepository(RefreshToken).save(
        em.getRepository(RefreshToken).create({ userId, tenantId, tokenId, hashedToken, expiresAt }),
      );
      await this.sessionService.create(userId, tenantId, tokenId, refreshTtlMinutes * 60, em);
    });

    return {
      access_token: this.jwtService.sign(payload, { expiresIn }),
      refresh_token: refreshPlain,
      userId,
      tenantId,
      role: user?.role,
    };
  }

  private generateRefreshToken() {
    const tokenId = randomBytes(16).toString('hex');
    const secret = randomBytes(48).toString('hex');
    return {
      tokenId,
      secret,
      token: `${tokenId}.${secret}`,
    };
  }

  private parseRefreshToken(refreshToken: string) {
    if (!refreshToken) throw new ForbiddenException('Invalid refresh token');
    const parts = refreshToken.split('.');

    // Legacy single-segment tokens are rejected: resolving them required an O(n)
    // bcrypt scan over every active refresh token (DoS amplification). Users holding
    // one must log in again.
    if (parts.length !== 2) {
      throw new ForbiddenException('Invalid refresh token');
    }

    const [tokenId, secret] = parts;
    if (!tokenId || !secret) throw new ForbiddenException('Invalid refresh token');
    return { tokenId, secret };
  }

  private async validateRefreshToken(refreshToken: string) {
    const { tokenId, secret } = this.parseRefreshToken(refreshToken);
    const token = await this.refreshRepo.findOne({ where: { tokenId } });

    if (!token) throw new ForbiddenException('Invalid refresh token');
    if (token.isRevoked || token.expiresAt < new Date()) {
      throw new ForbiddenException('Refresh token expired');
    }

    // Tokens issued before the switch to SHA-256 are still bcrypt hashes: keep accepting them.
    let match: boolean;
    if (token.hashedToken.startsWith('sha256:')) {
      const a = Buffer.from(token.hashedToken.slice(7), 'hex');
      const b = Buffer.from(sha256(secret), 'hex');
      match = a.length === b.length && timingSafeEqual(a, b);
    } else {
      match = await bcrypt.compare(secret, token.hashedToken);
    }
    if (!match) throw new ForbiddenException('Invalid refresh token');
    return token;
  }

  private async revokeToken(token: RefreshToken) {
    // Atomic revoke — safe against concurrent refresh of the same token.
    const res = await this.refreshRepo.update(
      { id: token.id, isRevoked: false },
      { isRevoked: true, revokedAt: new Date() },
    );
    if (res.affected === 0) {
      throw new ForbiddenException('Refresh token already used');
    }
    await this.sessionService.remove(token.userId, token.tokenId);
  }
}
