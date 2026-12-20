import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { DataSource } from 'typeorm';

/**
 * Cross-instance mutual exclusion for @Cron jobs.
 * Uses a transaction-scoped advisory lock, which is safe behind PgBouncer in transaction
 * pooling mode (session-level locks are not). The lock is held for the duration of the job
 * and released automatically on commit/rollback or if the process dies.
 * A per-process guard also prevents a slow run from overlapping with its own next tick.
 */
@Injectable()
export class CronLockService {
  private readonly logger = new Logger(CronLockService.name);
  private readonly running = new Set<string>();

  constructor(private readonly dataSource: DataSource) {}

  async run<T>(key: string, fn: () => Promise<T>): Promise<T | undefined> {
    if (this.running.has(key)) {
      this.logger.debug(`Cron "${key}" still running on this instance, skipping tick`);
      return undefined;
    }
    this.running.add(key);
    try {
      let result: T | undefined;
      await this.dataSource.transaction(async (em) => {
        const rows = await em.query(`SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok`, [`cron:${key}`]);
        if (!rows?.[0]?.ok) {
          this.logger.debug(`Cron "${key}" is running on another instance, skipping`);
          return;
        }
        result = await fn();
      });
      return result;
    } finally {
      this.running.delete(key);
    }
  }
}

@Global()
@Module({ providers: [CronLockService], exports: [CronLockService] })
export class CronLockModule {}

/** Put directly under @Cron(...). Falls back to running unlocked when no lock service is injected (unit tests). */
export function CronLocked(key: string): MethodDecorator {
  return (_target, _prop, descriptor: PropertyDescriptor) => {
    const original = descriptor.value;
    descriptor.value = async function (this: { cronLock?: CronLockService }, ...args: unknown[]) {
      if (!this.cronLock) return original.apply(this, args);
      return this.cronLock.run(key, () => original.apply(this, args));
    };
    return descriptor;
  };
}
