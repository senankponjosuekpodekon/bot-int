import { Request } from '@nestjs/common';
import { Body, Controller, Get, Post, Delete, UseGuards, Param } from '@nestjs/common';;
import { ApiKeyService } from './api-key.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard, Roles } from '../auth/guards/roles.guard';
import { UserRole } from '../auth/user.entity';
import { IsString, MinLength, MaxLength, IsArray, IsOptional, IsIn, ArrayMaxSize } from 'class-validator';
import { API_SCOPES } from './api-scopes';

class CreateApiKeyDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @IsArray()
  @ArrayMaxSize(10)
  @IsIn([...API_SCOPES], { each: true })
  @IsOptional()
  scopes?: string[];
}

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('api-keys')
export class ApiKeyController {
  constructor(private readonly apiKeyService: ApiKeyService) {}

  @Get()
  list(@Request() req) {
    return this.apiKeyService.list(req.user.tenantId);
  }

  @Post()
  async create(@Request() req, @Body() dto: CreateApiKeyDto) {
    const result = await this.apiKeyService.create(req.user.tenantId, dto.name, dto.scopes);
    return {
      id: result.apiKey.id,
      name: result.apiKey.name,
      prefix: result.apiKey.prefix,
      key: result.plainKey,
      message: 'Save this key securely. It will not be shown again.',
    };
  }

  @Delete(':id')
  delete(@Request() req, @Param('id') id: string) {
    return this.apiKeyService.delete(req.user.tenantId, id);
  }

  @Post(':id/revoke')
  revoke(@Request() req, @Param('id') id: string) {
    return this.apiKeyService.revoke(req.user.tenantId, id);
  }
}
