import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { CronLockService, CronLocked } from '../../common/cron-lock';

const BATCH = 5000;

/** Days from an env var; missing/invalid -> fallback; 0 -> disabled. */
const days = (name: string, fallback: number): number => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
};

/**
 * Daily data-retention job (GDPR storage limitation). Technical data is purged by default; customer
 * content (conversations, analytics) is only purged when a retention period is configured, because
 * deleting it is a business decision:
 *   RETENTION_CONVERSATION_DAYS (default 0 = keep)   messages, conversations, analytics, flow runs
 *   RETENTION_AUDIT_DAYS        (default 365)        audit log
 *   RETENTION_JOB_DAYS          (default 7)          finished queue jobs
 *   RETENTION_TOKEN_GRACE_DAYS  (default 30)         expired sessions / refresh tokens
 * Deletes run in batches so a large backlog never locks a table for long.
 */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Optional() private readonly cronLock?: CronLockService,
  ) {}

  @Cron('30 3 * * *')
  @CronLocked('gdpr.retention')
  async runDaily(): Promise<Record<string, number>> {
    const report: Record<string, number> = {};
    const ago = (d: number) => new Date(Date.now() - d * 86_400_000);

    const tokenGrace = ago(days('RETENTION_TOKEN_GRACE_DAYS', 30));
    report.sessions = await this.purge('sessions', `"expiresAt" < $1`, [tokenGrace]);
    report.refresh_tokens = await this.purge('refresh_tokens', `"expiresAt" < $1`, [tokenGrace]);

    const jobCut = ago(days('RETENTION_JOB_DAYS', 7));
    report.jobs = await this.purge('jobs', `status IN ('completed','failed') AND "createdAt" < $1`, [jobCut]);

    report.agent_memories = await this.purge('agent_memories', `"expiresAt" IS NOT NULL AND "expiresAt" < now()`, []);

    const auditDays = days('RETENTION_AUDIT_DAYS', 365);
    if (auditDays > 0) report.audit_logs = await this.purge('audit_logs', `"createdAt" < $1`, [ago(auditDays)]);

    const convDays = days('RETENTION_CONVERSATION_DAYS', 0);
    if (convDays > 0) {
      const cut = ago(convDays);
      report.messages = await this.purge(
        'messages',
        `"conversationId" IN (SELECT id FROM conversations WHERE "updatedAt" < $1)`,
        [cut],
      );
      report.conversation_analytics = await this.purge('conversation_analytics', `"createdAt" < $1`, [cut]);
      report.flow_executions = await this.purge('flow_executions', `"createdAt" < $1`, [cut]);
      report.conversations = await this.purge('conversations', `"updatedAt" < $1`, [cut]);
    }

    this.logger.log(`Retention run: ${JSON.stringify(report)}`);
    return report;
  }

  /** DELETE ... WHERE cond in batches of BATCH rows. Skips tables that do not exist. Returns rows deleted. */
  async purge(table: string, condition: string, params: unknown[]): Promise<number> {
    const exists = await this.dataSource.query(`SELECT to_regclass($1) AS t`, [`public."${table}"`]);
    if (!exists?.[0]?.t) return 0;
    let total = 0;
    for (;;) {
      const res = await this.dataSource.query(
        `DELETE FROM "${table}" WHERE ctid IN (SELECT ctid FROM "${table}" WHERE ${condition} LIMIT ${BATCH})`,
        params,
      );
      const n = Array.isArray(res) ? Number(res[1] ?? 0) : 0;
      total += n;
      if (n < BATCH) break;
    }
    return total;
  }
}
