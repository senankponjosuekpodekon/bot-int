import { describe, it, expect, jest } from '@jest/globals';
import { CronLockService, CronLocked } from './cron-lock';

const dsWithLock = (ok: boolean) =>
  ({ transaction: async (cb: any) => cb({ query: async () => [{ ok }] }) }) as any;

describe('CronLockService', () => {
  it('runs the job when the advisory lock is acquired', async () => {
    const svc = new CronLockService(dsWithLock(true));
    const fn = jest.fn(async () => 42);
    expect(await svc.run('k', fn)).toBe(42);
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it('skips when another instance holds the lock', async () => {
    const svc = new CronLockService(dsWithLock(false));
    const fn = jest.fn(async () => 1);
    expect(await svc.run('k', fn)).toBeUndefined();
    expect(fn).not.toHaveBeenCalled();
  });
  it('does not overlap with its own previous tick', async () => {
    const svc = new CronLockService(dsWithLock(true));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fn = jest.fn(async () => { await gate; return 1; });
    const first = svc.run('k', fn);
    const second = await svc.run('k', fn); // still running -> skipped
    release();
    await first;
    expect(second).toBeUndefined();
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it('@CronLocked runs unlocked when no lock service is injected', async () => {
    class T { cronLock?: CronLockService; @CronLocked('x') async job() { return 'ran'; } }
    expect(await new T().job()).toBe('ran');
  });
  it('@CronLocked goes through the lock when injected', async () => {
    class T { cronLock = new CronLockService(dsWithLock(false)); @CronLocked('x') async job() { return 'ran'; } }
    expect(await new T().job()).toBeUndefined();
  });
});
