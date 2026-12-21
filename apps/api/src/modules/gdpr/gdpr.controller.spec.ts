import { jest, describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { GdprController } from './gdpr.controller';
import { GdprService } from './gdpr.service';
import type { Response } from 'express';;

describe('GdprController', () => {
  let controller: GdprController;
  let gdprService: any;

  const mockRes: any = {
    setHeader: jest.fn(),
    send: jest.fn(),
    end: jest.fn(),
    destroy: jest.fn(),
  };

  beforeEach(async () => {
    gdprService = {
      streamExport: jest.fn().mockResolvedValue(undefined),
      eraseSubject: jest.fn().mockResolvedValue({ success: true, deletedCounts: { leads: 1 } }),
      deleteTenantData: jest.fn().mockResolvedValue({ deleted: true }),
      getAuditLog: jest.fn().mockResolvedValue({ data: [], total: 0 }),
    };

    const module = await Test.createTestingModule({
      controllers: [GdprController],
      providers: [{ provide: GdprService, useValue: gdprService }],
    }).compile();

    controller = module.get<GdprController>(GdprController);
  });

  it('streams the export as a JSON attachment and ends the response', async () => {
    const user = { tenantId: 't-1' };
    await controller.exportData({ user } as any, mockRes as Response);

    expect(gdprService.streamExport).toHaveBeenCalledWith('t-1', mockRes);
    expect(mockRes.setHeader).toHaveBeenCalledWith('Content-Type', 'application/json');
    expect(mockRes.end).toHaveBeenCalled();
  });

  it('aborts the connection if the export fails mid-stream', async () => {
    gdprService.streamExport.mockRejectedValueOnce(new Error('db down'));
    await controller.exportData({ user: { tenantId: 't-1' } } as any, mockRes as Response);
    expect(mockRes.destroy).toHaveBeenCalled();
  });

  it('erases one subject for the caller tenant only', async () => {
    const out = await controller.eraseSubject({ user: { tenantId: 't-1', id: 'u-1' } } as any, 'lead-1', undefined, undefined);
    expect(gdprService.eraseSubject).toHaveBeenCalledWith('t-1', { leadId: 'lead-1', visitorId: undefined, email: undefined }, 'u-1');
    expect(out.success).toBe(true);
  });

  it('requires DELETE confirmation for erasure', async () => {
    const user = { tenantId: 't-1', role: 'admin' };
    const result = await controller.deleteData({ user } as any, 'NO');

    expect(result).toEqual(expect.objectContaining({ error: expect.stringContaining('?confirm=DELETE') }));
    expect(gdprService.deleteTenantData).not.toHaveBeenCalled();
  });

  it('deletes tenant data when confirmed', async () => {
    const user = { tenantId: 't-1', role: 'admin' };
    const result = await controller.deleteData({ user } as any, 'DELETE');

    expect(gdprService.deleteTenantData).toHaveBeenCalledWith('t-1');
    expect(result).toEqual({ deleted: true });
  });

  it('lists audit log with defaults', async () => {
    const user = { tenantId: 't-1' };
    await controller.getAuditLog({ user } as any, 1, 20);
    await controller.getAuditLog({ user } as any, -4 as any, 99999 as any);
    expect(gdprService.getAuditLog).toHaveBeenLastCalledWith('t-1', 1, 200);

    expect(gdprService.getAuditLog).toHaveBeenCalledWith('t-1', 1, 20);
  });
});
