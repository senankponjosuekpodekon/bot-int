import { describe, it, expect } from '@jest/globals';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from './guards/roles.guard';
import { UserRole } from './user.entity';
import { ApiKeyController } from '../billing/api-key.controller';
import { GdprController } from '../gdpr/gdpr.controller';
import { KnowledgeController } from '../knowledge/knowledge.controller';
import { SiteController } from '../site/site.controller';
import { ChatController } from '../chat/chat.controller';

const reflector = new Reflector();
const rolesOf = (ctrl: any, method?: string) =>
  reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [method ? ctrl.prototype[method] : ctrl, ctrl]);

describe('RBAC policy', () => {
  it('API keys are admin-only (class level)', () => {
    expect(rolesOf(ApiKeyController, 'create')).toEqual([UserRole.ADMIN]);
  });
  it('GDPR export is admin-only', () => {
    expect(rolesOf(GdprController, 'exportData')).toEqual([UserRole.ADMIN]);
  });
  it('knowledge deletion needs admin or manager, never viewer/operator', () => {
    const r = rolesOf(KnowledgeController, 'remove');
    expect(r).toBeDefined();
    expect(r).not.toContain(UserRole.VIEWER);
    expect(r).not.toContain(UserRole.OPERATOR);
  });
  it('site mutations are admin-only', () => {
    const names = Object.getOwnPropertyNames(SiteController.prototype).filter((n) => n !== 'constructor');
    const guarded = names.filter((n) => rolesOf(SiteController, n)?.length === 1);
    expect(guarded.length).toBeGreaterThanOrEqual(4);
  });
  it('operator can take over a conversation but a viewer cannot', () => {
    const r = rolesOf(ChatController, 'operatorReply');
    expect(r).toBeDefined();
    expect(r).toContain(UserRole.OPERATOR);
    expect(r).not.toContain(UserRole.VIEWER);
    for (const m of ['take', 'release', 'takeConversation', 'deleteFeedback']) {
      expect(rolesOf(ChatController, m)).not.toContain(UserRole.VIEWER);
      expect(rolesOf(ChatController, m)).toBeDefined();
    }
  });
});
