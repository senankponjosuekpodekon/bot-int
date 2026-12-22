import { Request } from '@nestjs/common';
import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';;
import { IsString, IsNotEmpty, IsArray, IsOptional, IsObject } from 'class-validator';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { FlowsService } from './flows.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard, Roles } from '../auth/guards/roles.guard';
import { UserRole } from '../auth/user.entity';
import { UpdateFlowDto } from './dto/update-flow.dto';
import { PaginationDto } from '../../common/pagination.dto';

class CreateFlowDto {
  @IsString() @IsNotEmpty() agentId: string;
  @IsString() @IsNotEmpty() title: string;
  @IsString() @IsOptional() description?: string;
  @IsArray() fields: any[];
  @IsArray() @IsOptional()
  actions?: { type: string; config?: Record<string, any> }[];
}

class FlowResponseDto {
  @IsString() @IsNotEmpty() conversationId: string;
  @IsString() @IsNotEmpty() flowId: string;
  @IsObject() responses: Record<string, string>;
}

@ApiTags('flows')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('flows')
export class FlowsController {
  constructor(private readonly service: FlowsService) {}

  @Get()
  @ApiOperation({ summary: 'List all flows' })
  @ApiResponse({ status: 200, description: 'List of flows' })
  findAll(@Request() req) {
    return this.service.findAll(req.user.tenantId);
  }

  @Get('agent/:agentId')
  @ApiOperation({ summary: 'List flows by agent' })
  @ApiResponse({ status: 200, description: 'List of flows for agent' })
  findByAgent(@Request() req, @Param('agentId') agentId: string) {
    return this.service.findByAgent(req.user.tenantId, agentId);
  }

  // Declared before ':id' to avoid being shadowed by it.
  @Get('executions')
  @ApiOperation({ summary: 'List all flow executions for tenant' })
  @ApiResponse({ status: 200, description: 'Paginated flow executions' })
  findAllExecutions(@Request() req, @Query() query: PaginationDto) {
    return this.service.findExecutions(req.user.tenantId, undefined, query.page, query.limit);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get flow by ID' })
  @ApiResponse({ status: 200, description: 'Flow details' })
  findOne(@Request() req, @Param('id') id: string) {
    return this.service.findById(id, req.user.tenantId);
  }

  @Post()

  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Create a new flow' })
  @ApiResponse({ status: 201, description: 'Flow created' })
  create(@Request() req, @Body() dto: CreateFlowDto) {
    return this.service.create(req.user.tenantId, dto);
  }

  @Patch(':id')

  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Update flow by ID' })
  @ApiResponse({ status: 200, description: 'Flow updated' })
  update(@Request() req, @Param('id') id: string, @Body() dto: UpdateFlowDto) {
    return this.service.update(id, req.user.tenantId, dto);
  }

  @Delete(':id')

  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Delete flow by ID' })
  @ApiResponse({ status: 200, description: 'Flow deleted' })
  remove(@Request() req, @Param('id') id: string) {
    return this.service.delete(id, req.user.tenantId);
  }

  @Post('respond')
  @ApiOperation({ summary: 'Submit flow responses' })
  @ApiResponse({ status: 200, description: 'Flow response processed' })
  respond(@Request() req, @Body() dto: FlowResponseDto) {
    return this.service.processFlowResponse(req.user.tenantId, dto.conversationId, dto.flowId, dto.responses);
  }

  @Get(':id/executions')
  @ApiOperation({ summary: 'List executions for a specific flow' })
  @ApiResponse({ status: 200, description: 'Paginated flow executions' })
  findFlowExecutions(@Request() req, @Param('id') id: string, @Query() query: PaginationDto) {
    return this.service.findExecutions(req.user.tenantId, id, query.page, query.limit);
  }
}
