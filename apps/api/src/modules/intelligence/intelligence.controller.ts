import { Request } from '@nestjs/common';
import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';;
import { IntelligenceService } from './intelligence.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard, Roles } from '../auth/guards/roles.guard';
import { UserRole } from '../auth/user.entity';

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('intelligence')
export class IntelligenceController {
  constructor(private readonly service: IntelligenceService) {}

  @Get('dashboard')
  dashboard(@Request() req) {
    return this.service.getDashboard(req.user.tenantId);
  }

  @Get('insights')
  insights(@Request() req, @Query('type') type?: string, @Query('resolved') resolved?: string) {
    return this.service.getInsights(
      req.user.tenantId,
      type as any,
      resolved === 'true' ? true : resolved === 'false' ? false : undefined,
    );
  }

  @Post('insights/:id/resolve')
  resolve(@Request() req, @Param('id') id: string) {
    return this.service.resolveInsight(id, req.user.tenantId);
  }

  @Post('auto-enrich')
  autoEnrich(@Request() req, @Body() body: { keyword: string }) {
    return this.service.autoEnrichKnowledge(req.user.tenantId, body.keyword);
  }

  @Post('auto-adjust-scoring')
  @Roles(UserRole.SUPER_ADMIN) // cross-tenant: loops over every tenant
  autoAdjustScoring() {
    return this.service.autoAdjustLeadScoring();
  }

  @Post('auto-optimize-prompts')
  @Roles(UserRole.SUPER_ADMIN) // cross-tenant: loops over every tenant
  autoOptimizePrompts() {
    return this.service.autoOptimizePrompts();
  }

  @Post('auto-enrich-unanswered')
  @Roles(UserRole.SUPER_ADMIN) // cross-tenant: loops over every tenant
  autoEnrichUnanswered() {
    return this.service.autoEnrichUnansweredKnowledge();
  }

  @Get('platform/dashboard')
  @Roles(UserRole.SUPER_ADMIN) // cross-tenant: loops over every tenant
  platformDashboard() {
    return this.service.getPlatformDashboard();
  }

  @Get('platform/recommendations')
  @Roles(UserRole.SUPER_ADMIN) // cross-tenant: loops over every tenant
  platformRecommendations() {
    return this.service.getPlatformRecommendations();
  }

  @Get('channels')
  channelAnalytics(@Request() req, @Query('days') days?: string) {
    return this.service.getChannelAnalytics(req.user.tenantId, days ? Number(days) : 30);
  }
}
