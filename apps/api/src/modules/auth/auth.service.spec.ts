import { jest, describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from '@jest/globals';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { ObjectLiteral, Repository } from 'typeorm';
import { Tenant } from '../tenants/tenant.entity';
import { User } from './user.entity';
import { RefreshToken } from './refresh-token.entity';
import { TenantsService } from '../tenants/tenants.service';

// ESM: jest.mock doesn't hoist/transform — mock the module explicitly and
// import the service + bcrypt afterwards via dynamic import.
jest.unstable_mockModule('bcryptjs', () => ({
  default: {
    hash: jest.fn().mockResolvedValue('hashed-secret'),
    compare: jest.fn().mockResolvedValue(true),
  },
  hash: jest.fn().mockResolvedValue('hashed-secret'),
  compare: jest.fn().mockResolvedValue(true),
}));

const { AuthService } = await import('./auth.service');
const bcrypt = await import('bcryptjs');
import { SessionService } from './session.service';

type RepositoryMock<T extends ObjectLiteral> = Partial<Record<keyof Repository<T>, jest.Mock>>;

const createRepositoryMock = <T extends ObjectLiteral>(): RepositoryMock<T> => ({
  create: jest.fn(),
  save: jest.fn(),
  findOne: jest.fn(),
  find: jest.fn(),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
});

/** login() resolves the user through a case-insensitive query builder. */
const stubLoginUser = (repo: RepositoryMock<User>, user: unknown) => {
  const qb: any = { where: jest.fn().mockReturnThis(), getOne: jest.fn().mockResolvedValue(user) };
  (repo as any).createQueryBuilder = jest.fn(() => qb);
  return qb;
};

describe('AuthService', () => {
  let service: AuthService;
  let userRepo: RepositoryMock<User>;
  let refreshRepo: RepositoryMock<RefreshToken>;
  let tenantsService: { findByEmail: jest.Mock; create: jest.Mock };
  let jwtService: { sign: jest.Mock };
  let configService: { get: jest.Mock };
  let sessionService: { create: jest.Mock; remove: jest.Mock };
  let dataSource: { transaction: jest.Mock; query: jest.Mock };
  let tenantRepo: RepositoryMock<Tenant>;

  beforeEach(() => {
    userRepo = createRepositoryMock<User>();
    refreshRepo = createRepositoryMock<RefreshToken>();
    tenantsService = {
      findByEmail: jest.fn(),
      create: jest.fn(),
    };
    jwtService = {
      sign: jest.fn().mockReturnValue('signed-jwt'),
    };
    configService = {
      get: jest.fn((key: string, defaultValue?: string) => {
        if (key === 'JWT_EXPIRES_IN') return '15m';
        if (key === 'REFRESH_TOKEN_TTL_MINUTES') return 60 * 24;
        return defaultValue;
      }),
    };
    sessionService = {
      create: jest.fn().mockResolvedValue(undefined),
      remove: jest.fn().mockResolvedValue(undefined),
    };

    tenantRepo = createRepositoryMock<Tenant>();
    const em = {
      getRepository: (entity: any) => {
        if (entity === Tenant) return tenantRepo;
        if (entity === User) return userRepo;
        if (entity === RefreshToken) return refreshRepo;
        return {};
      },
    };
    dataSource = {
      transaction: jest.fn(async (cb: any) => cb(em)),
      query: jest.fn().mockResolvedValue([{ isActive: true }]), // tenants.isActive lookup in refresh()
    };

    service = new AuthService(
      userRepo as unknown as Repository<User>,
      refreshRepo as unknown as Repository<RefreshToken>,
      tenantsService as unknown as TenantsService,
      jwtService as unknown as JwtService,
      configService as unknown as ConfigService,
      sessionService as unknown as SessionService,
      dataSource as any,
    );

    jest.clearAllMocks();
  });

  it('registers a tenant + user and issues tokens', async () => {
    tenantsService.findByEmail.mockResolvedValue(null);
    tenantRepo.create?.mockImplementation((e: any) => e);
    tenantRepo.save?.mockResolvedValue({ id: 'tenant-1', email: 'acme@corp.io' });
    userRepo.create?.mockImplementation((e: any) => e);
    userRepo.save?.mockResolvedValue({ id: 'user-1', email: 'ceo@acme.io' });
    refreshRepo.create?.mockImplementation((entity: RefreshToken) => entity);
    (refreshRepo.save as jest.Mock).mockResolvedValue(undefined);

    const tokenSpy = jest
      .spyOn(service as unknown as { generateRefreshToken: () => any }, 'generateRefreshToken')
      .mockReturnValue({ tokenId: 'tid', secret: 'secret', token: 'tid.secret' });

    const result = await service.register({
      companyName: 'Acme',
      name: 'Jane',
      email: 'ceo@acme.io',
      password: 'password123',
    });

    expect(result).toEqual({
      access_token: 'signed-jwt',
      refresh_token: 'tid.secret',
      userId: 'user-1',
      tenantId: 'tenant-1',
    });
    expect(tenantRepo.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Acme', email: 'ceo@acme.io' }));
    expect(refreshRepo.save).toHaveBeenCalled();

    tokenSpy.mockRestore();
  });

  it('throws ConflictException when email already used', async () => {
    tenantsService.findByEmail.mockResolvedValue({ id: 'existing' });

    await expect(
      service.register({ companyName: 'Acme', name: 'Jane', email: 'ceo@acme.io', password: 'password123' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('throws UnauthorizedException when password is invalid', async () => {
    stubLoginUser(userRepo, { id: 'user-1', tenantId: 'tenant-1', password: 'hashed', isActive: true });
    ((bcrypt as any).compare as jest.Mock).mockResolvedValueOnce(false);

    await expect(
      service.login({ email: 'ceo@acme.io', password: 'wrong-pass' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('looks the user up case-insensitively with a normalised e-mail', async () => {
    const qb = stubLoginUser(userRepo, { id: 'user-1', tenantId: 'tenant-1', password: 'hashed', isActive: true });
    userRepo.findOne?.mockResolvedValue({ id: 'user-1', role: 'admin' });
    (refreshRepo.save as jest.Mock).mockResolvedValue(undefined);
    refreshRepo.create?.mockImplementation((e: any) => e);
    await service.login({ email: '  CEO@Acme.IO ', password: 'password123' });
    expect(qb.where).toHaveBeenCalledWith('LOWER(u.email) = :email', { email: 'ceo@acme.io' });
  });

  it('still runs a bcrypt comparison for an unknown e-mail (no timing oracle)', async () => {
    stubLoginUser(userRepo, null);
    const compare = (bcrypt as any).compare as jest.Mock;
    compare.mockClear();
    await expect(service.login({ email: 'ghost@x.io', password: 'whatever1A' })).rejects.toBeInstanceOf(UnauthorizedException);
    expect(compare).toHaveBeenCalledTimes(1);
  });

  it('rejects a deactivated user even with the right password', async () => {
    stubLoginUser(userRepo, { id: 'user-1', tenantId: 'tenant-1', password: 'hashed', isActive: false });
    await expect(service.login({ email: 'ceo@acme.io', password: 'password123' })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refreshes tokens and revokes the previous refresh token', async () => {
    const activeToken: RefreshToken = {
      id: 'db-id',
      tokenId: 'tid',
      hashedToken: 'hashed-secret',
      userId: 'user-1',
      tenantId: 'tenant-1',
      expiresAt: new Date(Date.now() + 3600 * 1000),
      createdAt: new Date(),
      isRevoked: false,
      revokedAt: null,
      user: null,
      tenant: null,
    } as unknown as RefreshToken;

    refreshRepo.findOne?.mockResolvedValue(activeToken);
    userRepo.findOne?.mockResolvedValue({ id: 'user-1', isActive: true, role: 'admin' });
    refreshRepo.create?.mockImplementation((entity: RefreshToken) => entity);
    (refreshRepo.save as jest.Mock).mockResolvedValue(undefined);

    const tokenSpy = jest
      .spyOn(service as unknown as { generateRefreshToken: () => any }, 'generateRefreshToken')
      .mockReturnValue({ tokenId: 'new-id', secret: 'new-secret', token: 'new-id.new-secret' });

    const result = await service.refresh({ refreshToken: 'tid.secret' });

    expect(result.refresh_token).toBe('new-id.new-secret');
    // Revocation is now an atomic conditional update; the new token is saved once.
    expect(refreshRepo.update).toHaveBeenCalledWith(
      expect.objectContaining({ isRevoked: false }),
      expect.objectContaining({ isRevoked: true }),
    );
    expect(refreshRepo.save).toHaveBeenCalledTimes(1);

    tokenSpy.mockRestore();
  });

  const activeRefreshToken = (hashedToken: string) =>
    ({ id: 'db-id', tokenId: 'tid', hashedToken, userId: 'user-1', tenantId: 'tenant-1', expiresAt: new Date(Date.now() + 3600_000), isRevoked: false }) as unknown as RefreshToken;

  it('refuses to refresh for a deactivated user', async () => {
    refreshRepo.findOne?.mockResolvedValue(activeRefreshToken('hashed-secret'));
    userRepo.findOne?.mockResolvedValue({ id: 'user-1', isActive: false });
    await expect(service.refresh({ refreshToken: 'tid.secret' })).rejects.toThrow('Account disabled');
  });

  it('refuses to refresh for a suspended tenant', async () => {
    refreshRepo.findOne?.mockResolvedValue(activeRefreshToken('hashed-secret'));
    userRepo.findOne?.mockResolvedValue({ id: 'user-1', isActive: true });
    dataSource.query.mockResolvedValueOnce([{ isActive: false }]);
    await expect(service.refresh({ refreshToken: 'tid.secret' })).rejects.toThrow('Account disabled');
  });

  it('accepts a sha256-hashed refresh token and rejects a wrong secret', async () => {
    const { createHash } = await import('crypto');
    const hashed = 'sha256:' + createHash('sha256').update('good-secret').digest('hex');
    refreshRepo.findOne?.mockResolvedValue(activeRefreshToken(hashed));
    userRepo.findOne?.mockResolvedValue({ id: 'user-1', isActive: true, role: 'admin' });
    refreshRepo.create?.mockImplementation((e: any) => e);
    (refreshRepo.save as jest.Mock).mockResolvedValue(undefined);
    await expect(service.refresh({ refreshToken: 'tid.good-secret' })).resolves.toBeDefined();
    refreshRepo.findOne?.mockResolvedValue(activeRefreshToken(hashed));
    await expect(service.refresh({ refreshToken: 'tid.bad-secret' })).rejects.toThrow('Invalid refresh token');
  });

  it('stores newly issued refresh tokens as sha256 (not bcrypt)', async () => {
    stubLoginUser(userRepo, { id: 'user-1', tenantId: 'tenant-1', password: 'hashed', isActive: true });
    userRepo.findOne?.mockResolvedValue({ id: 'user-1', role: 'admin' });
    refreshRepo.create?.mockImplementation((e: any) => e);
    (refreshRepo.save as jest.Mock).mockResolvedValue(undefined);
    await service.login({ email: 'ceo@acme.io', password: 'password123' });
    expect((refreshRepo.create as jest.Mock).mock.calls.at(-1)![0]).toEqual(
      expect.objectContaining({ hashedToken: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) }),
    );
  });
});
