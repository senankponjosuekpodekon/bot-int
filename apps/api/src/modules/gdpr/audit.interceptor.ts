import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { Observable, tap } from 'rxjs';
import { GdprService } from './gdpr.service';
import { AuditAction } from './audit-log.entity';

export const AUDIT_RESOURCE = 'audit_resource';
export const AuditResource = (resource: string) => {
  return (target: any, propertyKey?: string, descriptor?: PropertyDescriptor) => {
    if (descriptor) {
      Reflect.defineMetadata(AUDIT_RESOURCE, resource, descriptor.value);
      return descriptor;
    }
    Reflect.defineMetadata(AUDIT_RESOURCE, resource, target);
    return target;
  };
};

/** Paths that fire constantly and carry no audit value. */
const IGNORED = [/\/typing$/, /\/events$/, /\/stream$/];

/**
 * Records every authenticated state-changing request (POST/PATCH/PUT/DELETE), successful or
 * failed, as an audit entry. Registered globally (APP_INTERCEPTOR). It never logs request
 * bodies, only method, path, status and the acting user. Audit failures never break a request.
 * `@AuditResource('name')` still overrides the resource label derived from the controller.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly gdprService: GdprService,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest<Request>();
    const method = request.method;
    if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) return next.handle();
    if (IGNORED.some((re) => re.test(request.path))) return next.handle();

    const record = (status: number) => {
      // `user` is only set once the route's guards have run, so read it here, not before.
      const user = (request as any).user;
      if (!user?.tenantId) return;
      const resource =
        this.reflector.getAllAndOverride<string>(AUDIT_RESOURCE, [context.getHandler(), context.getClass()]) ||
        context.getClass().name.replace(/Controller$/, '').toLowerCase();
      this.gdprService
        .logAudit(
          user.tenantId,
          this.methodToAction(method),
          resource,
          this.extractResourceId(request),
          user.id,
          { method, path: request.path, status },
          request.ip,
        )
        .catch(() => undefined);
    };

    return next.handle().pipe(
      tap({
        next: () => record(context.switchToHttp().getResponse()?.statusCode ?? 200),
        error: (err) => record(err?.getStatus?.() ?? err?.status ?? 500),
      }),
    );
  }

  private methodToAction(method: string): AuditAction {
    switch (method) {
      case 'POST': return AuditAction.CREATE;
      case 'PATCH':
      case 'PUT': return AuditAction.UPDATE;
      case 'DELETE': return AuditAction.DELETE;
      default: return AuditAction.UPDATE;
    }
  }

  private extractResourceId(request: Request): string | undefined {
    const params = (request as any).params;
    return params?.id || params?.agentId || params?.leadId || undefined;
  }
}
