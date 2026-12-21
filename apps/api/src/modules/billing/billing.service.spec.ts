import { jest, describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from '@jest/globals';
import { Conversation } from '../chat/conversation.entity';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { BillingService } from './billing.service';
import { Subscription, PlanType, SubscriptionStatus } from './subscription.entity';

describe('BillingService', () => {
  let service: BillingService;

  const mockSubRepo = {
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    createQueryBuilder: jest.fn(),
  };

  const mockConvRepo = {
    count: jest.fn(),
  };

  const mockConfig = {
    get: jest.fn((key: string, fallback?: any) => fallback),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BillingService,
        { provide: getRepositoryToken(Subscription), useValue: mockSubRepo },
        { provide: getRepositoryToken(Conversation), useValue: mockConvRepo },
        { provide: ConfigService, useValue: mockConfig },
        { provide: 'PAYMENT_SDK', useValue: null },
      ],
    }).compile();

    service = module.get<BillingService>(BillingService);
  });

  afterEach(() => jest.clearAllMocks());

  describe('getSubscription', () => {
    it('should return existing subscription', async () => {
      const sub = { tenantId: 't1', plan: PlanType.GROWTH } as Subscription;
      mockSubRepo.findOne.mockResolvedValue(sub as any);

      const result = await service.getSubscription('t1');
      expect(result).toEqual(sub);
      expect(mockSubRepo.findOne).toHaveBeenCalledWith({ where: { tenantId: 't1' } });
    });

    it('should create free subscription if none exists', async () => {
      const created = { tenantId: 't1', plan: PlanType.FREE, status: SubscriptionStatus.FREE };
      mockSubRepo.findOne.mockResolvedValue(null); // getSubscription + createFree both call findOne
      mockSubRepo.create.mockReturnValue(created as any);
      mockSubRepo.save.mockResolvedValue(created as any);

      const result = await service.getSubscription('t1');
      expect(result.plan).toBe(PlanType.FREE);
    });
  });

  describe('checkQuota', () => {
    it('should allow when within limit', async () => {
      const sub = {
        tenantId: 't1',
        plan: PlanType.GROWTH,
        status: SubscriptionStatus.ACTIVE,
        conversationsThisMonth: 100,
        meteringResetAt: new Date(),
        trialEndsAt: null,
      } as any;
      mockSubRepo.findOne.mockResolvedValue(sub);
      mockSubRepo.save.mockResolvedValue(sub);

      const result = await service.checkQuota('t1');
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(4900);
    });

    it('should block free plan at limit', async () => {
      const sub = {
        tenantId: 't1',
        plan: PlanType.FREE,
        status: SubscriptionStatus.FREE,
        conversationsThisMonth: 50,
        meteringResetAt: new Date(),
        trialEndsAt: null,
      } as any;
      mockSubRepo.findOne.mockResolvedValue(sub);

      const result = await service.checkQuota('t1');
      expect(result.allowed).toBe(false);
      expect(result.remaining).toBe(0);
    });

    it('should allow overage for paid plans', async () => {
      const sub = {
        tenantId: 't1',
        plan: PlanType.GROWTH,
        status: SubscriptionStatus.ACTIVE,
        conversationsThisMonth: 5000,
        meteringResetAt: new Date(),
        trialEndsAt: null,
      } as any;
      mockSubRepo.findOne.mockResolvedValue(sub);

      const result = await service.checkQuota('t1');
      expect(result.allowed).toBe(true);
      expect(result.overage).toBe(true);
    });

    it('should block canceled subscription', async () => {
      const sub = {
        tenantId: 't1',
        plan: PlanType.GROWTH,
        status: SubscriptionStatus.CANCELED,
        conversationsThisMonth: 0,
        trialEndsAt: null,
      } as any;
      mockSubRepo.findOne.mockResolvedValue(sub);

      const result = await service.checkQuota('t1');
      expect(result.allowed).toBe(false);
    });
  });

  describe('handleStripeWebhook', () => {
    it('should activate subscription on invoice.payment_succeeded', async () => {
      const sub = {
        id: 'sub-1',
        stripeSubscriptionId: 'sub_stripe_1',
        status: SubscriptionStatus.PAST_DUE,
        currentPeriodEnd: null,
      } as any;
      mockSubRepo.findOne.mockResolvedValue(sub);
      mockSubRepo.save.mockResolvedValue(sub);

      const event = {
        type: 'invoice.payment_succeeded',
        data: {
          object: {
            subscription: 'sub_stripe_1',
            period_end: 1893456000,
          },
        },
      };

      await service.handleStripeWebhook(event);
      expect(mockSubRepo.findOne).toHaveBeenCalledWith({ where: { stripeSubscriptionId: 'sub_stripe_1' } });
      expect(sub.status).toBe(SubscriptionStatus.ACTIVE);
      expect(sub.currentPeriodEnd).toEqual(new Date(1893456000 * 1000));
      expect(mockSubRepo.save).toHaveBeenCalledWith(sub);
    });
  });

  describe('consumeQuota', () => {
    const qbWith = (affected: number) => {
      const qb: any = {};
      for (const m of ['update', 'set', 'where', 'andWhere', 'setParameters']) qb[m] = jest.fn().mockReturnValue(qb);
      qb.execute = jest.fn().mockResolvedValue({ affected });
      mockSubRepo.createQueryBuilder.mockReturnValue(qb);
      return qb;
    };

    it('free plan: conditional atomic update denies when the limit is reached', async () => {
      mockSubRepo.findOne.mockResolvedValue({ tenantId: 't1', plan: PlanType.FREE, status: SubscriptionStatus.FREE, conversationsThisMonth: 999, meteringResetAt: new Date() } as any);
      const qb = qbWith(0);
      const r = await service.consumeQuota('t1');
      expect(r.allowed).toBe(false);
      expect(qb.andWhere).toHaveBeenCalledWith(expect.stringContaining('"conversationsThisMonth" < :limit'), expect.any(Object));
    });

    it('free plan: allows when the conditional update affects a row', async () => {
      mockSubRepo.findOne.mockResolvedValue({ tenantId: 't1', plan: PlanType.FREE, status: SubscriptionStatus.FREE, conversationsThisMonth: 1, meteringResetAt: new Date() } as any);
      qbWith(1);
      expect((await service.consumeQuota('t1')).allowed).toBe(true);
    });

    it('denies canceled subscriptions without touching the counter', async () => {
      mockSubRepo.findOne.mockResolvedValue({ tenantId: 't1', plan: PlanType.GROWTH, status: SubscriptionStatus.CANCELED } as any);
      expect((await service.consumeQuota('t1')).allowed).toBe(false);
      expect(mockSubRepo.createQueryBuilder).not.toHaveBeenCalled();
    });
  });

  describe('checkQuota across months', () => {
    it('a free tenant at the limit last month is not locked out in a new month', async () => {
      const old = new Date(); old.setUTCMonth(old.getUTCMonth() - 1);
      mockSubRepo.findOne.mockResolvedValue({ tenantId: 't1', plan: PlanType.FREE, status: SubscriptionStatus.FREE, conversationsThisMonth: 100000, meteringResetAt: old } as any);
      expect((await service.checkQuota('t1')).allowed).toBe(true);
    });
  });

  describe('incrementUsage', () => {
    const setupQb = () => {
      const qb: any = { params: undefined as any };
      qb.update = jest.fn().mockReturnValue(qb);
      qb.set = jest.fn().mockReturnValue(qb);
      qb.where = jest.fn().mockReturnValue(qb);
      qb.setParameters = jest.fn((p: any) => { qb.params = p; return qb; });
      qb.execute = jest.fn().mockResolvedValue({ affected: 1 });
      mockSubRepo.createQueryBuilder.mockReturnValue(qb);
      return qb;
    };

    it('should atomically increment usage with plan limit parameters', async () => {
      const sub = {
        tenantId: 't1',
        plan: PlanType.STARTER,
        conversationsThisMonth: 1000,
        overageConversations: 0,
        meteringResetAt: new Date(),
      } as any;
      mockSubRepo.findOne.mockResolvedValue(sub);
      const qb = setupQb();

      await service.incrementUsage('t1');
      expect(qb.where).toHaveBeenCalledWith('"tenantId" = :tenantId', { tenantId: 't1' });
      expect(qb.setParameters).toHaveBeenCalledWith(expect.objectContaining({ limit: 1000 }));
      expect(qb.execute).toHaveBeenCalled();
    });

    it('should run the atomic reset+increment update on a new month', async () => {
      const oldDate = new Date();
      oldDate.setMonth(oldDate.getMonth() - 1);

      const sub = {
        tenantId: 't1',
        plan: PlanType.GROWTH,
        conversationsThisMonth: 5000,
        overageConversations: 100,
        meteringResetAt: oldDate,
      } as any;
      mockSubRepo.findOne.mockResolvedValue(sub);
      const qb = setupQb();

      await service.incrementUsage('t1');
      expect(qb.execute).toHaveBeenCalled();
    });
  });

  describe('getUsageStats', () => {
    it('should return monthly actual and projected conversations', async () => {
      const sub = {
        tenantId: 't1',
        plan: PlanType.STARTER,
        status: SubscriptionStatus.ACTIVE,
        conversationsThisMonth: 100,
        overageConversations: 0,
        trialEndsAt: null,
      } as any;
      mockSubRepo.findOne.mockResolvedValue(sub);
      mockSubRepo.save.mockResolvedValue(sub);
      mockConvRepo.count.mockResolvedValue(10);

      const result = await service.getUsageStats('t1');

      expect(mockConvRepo.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ tenantId: 't1' }),
        }),
      );
      expect(result.actualConversations).toBe(10);
      expect(result.projectedConversationsThisMonth).toBeGreaterThanOrEqual(10);
      expect(result.conversationsUsed).toBe(100);
    });
  });
});
