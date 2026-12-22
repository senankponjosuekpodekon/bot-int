import { Request } from '@nestjs/common';
import { Controller, Get, Delete, UseGuards, Res, Query, Body } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Roles, RolesGuard } from '../auth/guards/roles.guard';
import { UserRole } from '../auth/user.entity';
import { GdprService } from './gdpr.service';
import type { Response } from 'express';;

@ApiTags('gdpr')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('gdpr')
export class GdprController {
  constructor(private readonly gdprService: GdprService) {}

  @Get('export')

  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Export all tenant data as JSON (GDPR Article 20 — data portability)' })
  @ApiResponse({ status: 200, description: 'JSON file with all tenant data' })
  async exportData(@Request() req, @Res() res: Response) {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="stiamond-data-export-${Date.now()}.json"`);
    try {
      await this.gdprService.streamExport(req.user.tenantId, res);
      res.end();
    } catch (err) {
      // Headers are already sent: abort the connection so the client sees a failed download
      // instead of a silently truncated (invalid) JSON file.
      res.destroy(err as Error);
    }
  }

  @Delete('subject')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Erase everything held about one person: lead, visitor or e-mail (GDPR Article 17)' })
  // Identifiers travel in the body, never the query string: the request logging middleware records
  // full URLs, and an e-mail in the URL would leak the very PII this endpoint erases into the logs.
  async eraseSubject(
    @Request() req,
    @Body() body: { leadId?: string; visitorId?: string; email?: string },
  ) {
    return this.gdprService.eraseSubject(req.user.tenantId, body ?? {}, req.user.id);
  }

  @Delete('delete')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Delete all tenant data (GDPR Article 17 — right to erasure)' })
  @ApiResponse({ status: 200, description: 'Deletion scheduled with confirmation token' })
  async deleteData(@Request() req, @Query('confirm') confirm: string) {
    if (confirm !== 'DELETE') {
      return { error: 'Pass ?confirm=DELETE to confirm deletion. This action is irreversible.' };
    }
    return this.gdprService.deleteTenantData(req.user.tenantId);
  }

  @Get('audit-log')
  @ApiOperation({ summary: 'Get audit log for the tenant (GDPR Article 15 — right of access)' })
  @ApiResponse({ status: 200, description: 'Audit log entries' })
  async getAuditLog(@Request() req, @Query('page') page = 1, @Query('limit') limit = 50) {
    const p = Math.max(1, Math.floor(Number(page)) || 1);
    const l = Math.min(200, Math.max(1, Math.floor(Number(limit)) || 50));
    return this.gdprService.getAuditLog(req.user.tenantId, p, l);
  }
}
