import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository, LessThan } from 'typeorm';
import { SessionEntity } from './session.entity';

export interface Session {
  userId: string;
  tenantId: string;
  tokenId: string;
  createdAt: string;
}

@Injectable()
export class SessionService {
  constructor(
    @InjectRepository(SessionEntity)
    private readonly repo: Repository<SessionEntity>,
  ) {}

  async create(userId: string, tenantId: string, tokenId: string, ttlSeconds: number, em?: EntityManager): Promise<void> {
    const repo = em ? em.getRepository(SessionEntity) : this.repo;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    await repo.save(repo.create({ userId, tenantId, tokenId, expiresAt }));
  }

  async findByUser(userId: string): Promise<Session[]> {
    const rows = await this.repo.find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
    const now = new Date();
    return rows
      .filter((r) => r.expiresAt > now)
      .map((r) => ({
        userId: r.userId,
        tenantId: r.tenantId,
        tokenId: r.tokenId,
        createdAt: r.createdAt.toISOString(),
      }));
  }

  async remove(userId: string, tokenId: string): Promise<void> {
    await this.repo.delete({ userId, tokenId });
  }

  /**
   * Revoke a session for real: the refresh token behind it is marked revoked too. Deleting only the
   * `sessions` row (the old behaviour) left the refresh token fully usable.
   */
  async revoke(userId: string, tokenId: string): Promise<void> {
    await this.repo.manager.transaction(async (em) => {
      await em.query(
        `UPDATE refresh_tokens SET "isRevoked" = true, "revokedAt" = now() WHERE "userId" = $1 AND "tokenId" = $2`,
        [userId, tokenId],
      );
      await em.getRepository(SessionEntity).delete({ userId, tokenId });
    });
  }

  /** Revoke every refresh token and session of a user (deactivation, password reset, role change). */
  async revokeAllForUser(userId: string): Promise<void> {
    await this.repo.manager.transaction(async (em) => {
      await em.query(
        `UPDATE refresh_tokens SET "isRevoked" = true, "revokedAt" = now() WHERE "userId" = $1 AND "isRevoked" = false`,
        [userId],
      );
      await em.getRepository(SessionEntity).delete({ userId });
    });
  }

  async get(userId: string, tokenId: string): Promise<Session | null> {
    const row = await this.repo.findOne({ where: { userId, tokenId } });
    if (!row || row.expiresAt <= new Date()) return null;
    return {
      userId: row.userId,
      tenantId: row.tenantId,
      tokenId: row.tokenId,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async cleanupExpired(): Promise<void> {
    await this.repo.delete({ expiresAt: LessThan(new Date()) });
  }
}
