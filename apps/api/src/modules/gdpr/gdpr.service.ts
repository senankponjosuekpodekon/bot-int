import { anonymizeIp } from '../../common/ip';
import { BadRequestException } from '@nestjs/common';
import { eraseSubject, SubjectRef } from './subject-erasure';
import { streamTenantExport, ExportSink } from './tenant-export';
import { eraseTenantRows } from '../../common/tenant-erasure';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuditLog, AuditAction } from './audit-log.entity';
import { User } from '../auth/user.entity';
import { Agent } from '../agents/agent.entity';
import { Conversation } from '../chat/conversation.entity';
import { Message } from '../chat/message.entity';
import { Lead } from '../leads/lead.entity';
import { KnowledgeDocument } from '../knowledge/knowledge-document.entity';
import { Product } from '../products/product.entity';
import { Quote } from '../quotes/quote.entity';
import { AgentMemory } from '../agents/agent-memory.entity';
import { AgentWorkflow } from '../agents/agent-workflow.entity';
import { AgentFeedback } from '../chat/agent-feedback.entity';
import { Subscription } from '../billing/subscription.entity';
import { ApiKey } from '../billing/api-key.entity';
import { Integration } from '../integrations/integration.entity';

@Injectable()
export class GdprService {
  private readonly logger = new Logger(GdprService.name);

  constructor(
    @InjectRepository(AuditLog)
    private readonly auditRepo: Repository<AuditLog>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(Agent)
    private readonly agentRepo: Repository<Agent>,
    @InjectRepository(Conversation)
    private readonly convRepo: Repository<Conversation>,
    @InjectRepository(Message)
    private readonly msgRepo: Repository<Message>,
    @InjectRepository(Lead)
    private readonly leadRepo: Repository<Lead>,
    @InjectRepository(KnowledgeDocument)
    private readonly docRepo: Repository<KnowledgeDocument>,
    @InjectRepository(Product)
    private readonly productRepo: Repository<Product>,
    @InjectRepository(Quote)
    private readonly quoteRepo: Repository<Quote>,
    @InjectRepository(AgentMemory)
    private readonly memoryRepo: Repository<AgentMemory>,
    @InjectRepository(AgentWorkflow)
    private readonly workflowRepo: Repository<AgentWorkflow>,
    @InjectRepository(AgentFeedback)
    private readonly feedbackRepo: Repository<AgentFeedback>,
    @InjectRepository(Subscription)
    private readonly subRepo: Repository<Subscription>,
    @InjectRepository(ApiKey)
    private readonly apiKeyRepo: Repository<ApiKey>,
    @InjectRepository(Integration)
    private readonly integrationRepo: Repository<Integration>,
    private readonly dataSource: DataSource,
  ) {}

  /** Stream the full tenant export (see tenant-export.ts): bounded memory, secrets omitted. */
  async streamExport(tenantId: string, out: ExportSink): Promise<void> {
    await streamTenantExport(this.dataSource, tenantId, out);
  }

  /**
   * Right to erasure for ONE person (lead / visitor / e-mail) within a tenant. Runs in a single
   * transaction and leaves an audit entry containing only row counts, never the erased data.
   */
  async eraseSubject(
    tenantId: string,
    subject: SubjectRef,
    actorId?: string,
  ): Promise<{ success: boolean; deletedCounts: Record<string, number> }> {
    if (!subject.leadId && !subject.visitorId && !subject.email) {
      throw new BadRequestException('Provide at least one of leadId, visitorId or email');
    }
    const counts = await this.dataSource.transaction((em) => eraseSubject(em, tenantId, subject));
    await this.logAudit(tenantId, 'delete', 'gdpr_subject', subject.leadId, actorId, { deletedCounts: counts }).catch(() => undefined);
    return { success: true, deletedCounts: counts };
  }

  async deleteTenantData(tenantId: string): Promise<{ success: boolean; deletedCounts: Record<string, number> }> {
    // One transaction: either everything is erased or nothing is (no half-deleted tenant).
    const counts = await this.dataSource.transaction((em) => eraseTenantRows(em, tenantId));
    this.logger.log(`Tenant ${tenantId} data deleted: ${JSON.stringify(counts)}`);
    return { success: true, deletedCounts: counts };
  }

  async logAudit(
    tenantId: string,
    action: AuditAction | string,
    resource: string,
    resourceId?: string,
    userId?: string,
    details?: Record<string, any>,
    ipAddress?: string,
  ): Promise<void> {
    await this.auditRepo.save(
      this.auditRepo.create({
        tenantId,
        action,
        resource,
        resourceId,
        userId,
        details,
        ipAddress: anonymizeIp(ipAddress),
      }),
    );
  }

  async getAuditLog(tenantId: string, page = 1, limit = 50) {
    const skip = (page - 1) * limit;
    const [data, total] = await this.auditRepo.findAndCount({
      where: { tenantId },
      order: { createdAt: 'DESC' },
      skip,
      take: Math.min(limit, 200),
    });
    return {
      data,
      meta: { page, limit, total, hasMore: skip + data.length < total },
    };
  }
}
