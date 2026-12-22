import { Request } from '@nestjs/common';
import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Query, Res, UseGuards, UseInterceptors, UploadedFile } from '@nestjs/common';;
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';;
import { existsSync, promises as fs } from 'fs';
import { extname, join, resolve } from 'path';
import { randomUUID } from 'crypto';
import { ChatService } from './chat.service';
import { ChatEventsService } from './chat-events.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard, Roles } from '../auth/guards/roles.guard';
import { UserRole } from '../auth/user.entity';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { AttachLeadDto } from './dto/attach-lead.dto';
import { ListConversationsDto } from './dto/list-conversations.dto';
import { UpdateConversationStatusDto } from './dto/update-conversation-status.dto';
import { CreateFeedbackDto } from './dto/create-feedback.dto';
import { OperatorReplyDto } from './dto/operator-reply.dto';

const UPLOAD_DIR = resolve(process.cwd(), 'uploads');
const ALLOWED_UPLOAD_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
const ALLOWED_UPLOAD_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.pdf', '.txt', '.csv', '.doc', '.docx']);

class SendMessageDto {
  @IsString() @IsNotEmpty() agentId: string;
  @IsString() @IsNotEmpty() @MaxLength(4000) message: string;
  @IsString() @IsOptional() conversationId?: string;
  @IsString() @IsOptional() visitorId?: string;
  @Type(() => Boolean)
  @IsBoolean()
  @IsOptional()
  captureLead?: boolean;
  @IsOptional()
  regionContext?: { ip?: string; phone?: string; browserLanguage?: string; timezone?: string; userSelectedRegion?: string };
}

@ApiTags('chat')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('chat')
export class ChatController {
  constructor(
    private readonly chatService: ChatService,
    private readonly chatEvents: ChatEventsService,
  ) {}

  @Post('send')

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.OPERATOR)
  @ApiOperation({ summary: 'Send a message to an agent' })
  @ApiResponse({ status: 200, description: 'AI reply with conversation + lead info' })
  send(@Request() req, @Body() dto: SendMessageDto) {
    return this.chatService.sendMessage(
      req.user.tenantId,
      dto.agentId,
      dto.message,
      dto.conversationId,
      dto.visitorId,
      dto.captureLead,
      undefined,
      dto.regionContext as any,
    );
  }

  @Get('operator/inbox')
  @ApiOperation({ summary: 'List conversations handed off to human operators' })
  @ApiResponse({ status: 200, description: 'Paginated list of conversations needing attention' })
  getOperatorInbox(@Request() req, @Query() query: ListConversationsDto) {
    return this.chatService.getConversations(req.user.tenantId, {
      ...query,
      status: 'handed_off' as any,
    });
  }

  @Post('operator/:conversationId/take')

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.OPERATOR)
  @ApiOperation({ summary: 'Operator takes over a conversation' })
  @ApiResponse({ status: 200, description: 'Conversation status set to open' })
  takeConversation(@Request() req, @Param('conversationId') id: string) {
    return this.chatService.takeConversation(id, req.user.tenantId);
  }

  @Get('analytics')
  @ApiOperation({ summary: 'Get dashboard KPIs and analytics' })
  @ApiResponse({ status: 200, description: 'Dashboard metrics' })
  getAnalytics(@Request() req, @Query('from') from?: string, @Query('to') to?: string) {
    return this.chatService.getDashboardMetrics(req.user.tenantId, from, to);
  }

  @Get('conversations')
  @ApiOperation({ summary: 'List conversations (paginated)' })
  @ApiResponse({ status: 200, description: 'Paginated list of conversations' })
  getConversations(@Request() req, @Query() query: ListConversationsDto) {
    return this.chatService.getConversations(req.user.tenantId, query);
  }

  @Get('history/:conversationId')
  @ApiOperation({ summary: 'Get conversation message history' })
  @ApiResponse({ status: 200, description: 'List of messages' })
  getHistory(@Request() req, @Param('conversationId') id: string) {
    return this.chatService.getHistory(id, req.user.tenantId);
  }

  @Get('transcript/:conversationId')
  @ApiOperation({ summary: 'Export conversation transcript' })
  @ApiResponse({ status: 200, description: 'Conversation transcript with messages' })
  exportTranscript(@Request() req, @Param('conversationId') id: string) {
    return this.chatService.exportTranscript(id, req.user.tenantId);
  }

  @Patch(':conversationId/lead')

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.OPERATOR)
  @ApiOperation({ summary: 'Attach a lead to a conversation' })
  @ApiResponse({ status: 200, description: 'Lead attached' })
  attachLead(
    @Request() req,
    @Param('conversationId') id: string,
    @Body() dto: AttachLeadDto,
  ) {
    return this.chatService.attachLead(id, req.user.tenantId, dto.leadId);
  }

  @Patch(':conversationId/status')

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.OPERATOR)
  @ApiOperation({ summary: 'Update conversation status' })
  @ApiResponse({ status: 200, description: 'Status updated' })
  updateStatus(
    @Request() req,
    @Param('conversationId') id: string,
    @Body() dto: UpdateConversationStatusDto,
  ) {
    return this.chatService.updateStatus(id, req.user.tenantId, dto.status);
  }

  @Post('upload')

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.OPERATOR)
  @ApiOperation({ summary: 'Upload a file attachment' })
  @ApiResponse({ status: 200, description: 'File uploaded' })
  @UseInterceptors(FileInterceptor('file', {
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      if (!ALLOWED_UPLOAD_MIME.has(file.mimetype)) {
        return cb(new BadRequestException('Unsupported file type'), false);
      }
      cb(null, true);
    },
  }))
  async uploadFile(@UploadedFile() file: any) {
    if (!file) throw new BadRequestException('No file provided');
    const ext = (extname(file.originalname || '') || '').toLowerCase();
    const safeName = `${randomUUID()}${ALLOWED_UPLOAD_EXT.has(ext) ? ext : '.bin'}`;
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    await fs.writeFile(join(UPLOAD_DIR, safeName), file.buffer);
    return {
      filename: file.originalname,
      size: file.size,
      mimetype: file.mimetype,
      url: `/api/chat/files/${safeName}`,
    };
  }

  @Get('files/:name')
  @ApiOperation({ summary: 'Download an uploaded file' })
  @ApiResponse({ status: 200, description: 'File content' })
  async downloadFile(@Param('name') name: string, @Res() res: Response) {
    if (!/^[a-zA-Z0-9._-]+$/.test(name) || name.includes('..')) {
      throw new BadRequestException('Invalid file name');
    }
    const filePath = join(UPLOAD_DIR, name);
    if (!existsSync(filePath)) throw new NotFoundException('File not found');
    res.setHeader('Content-Disposition', 'attachment');
    res.sendFile(filePath);
  }

  @Post('feedback')

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.OPERATOR)
  @ApiOperation({ summary: 'Create feedback correction for an agent reply' })
  @ApiResponse({ status: 201, description: 'Feedback created' })
  createFeedback(
    @Request() req,
    @Body() dto: CreateFeedbackDto,
  ) {
    return this.chatService.createFeedback(
      req.user.tenantId,
      dto.agentId,
      dto.userMessage,
      dto.originalReply,
      dto.correctedReply,
      dto.reason,
    );
  }

  @Get('feedback')
  @ApiOperation({ summary: 'List feedback for a tenant' })
  @ApiResponse({ status: 200, description: 'List of feedback entries' })
  getFeedback(@Request() req, @Query('agentId') agentId?: string) {
    return this.chatService.getFeedback(req.user.tenantId, agentId);
  }

  @Delete('feedback/:id')

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.OPERATOR)
  @ApiOperation({ summary: 'Delete feedback by ID' })
  @ApiResponse({ status: 200, description: 'Feedback deleted' })
  deleteFeedback(@Request() req, @Param('id') id: string) {
    return this.chatService.deleteFeedback(id, req.user.tenantId);
  }

  @Post(':id/take')

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.OPERATOR)
  @ApiOperation({ summary: 'Operator takes over a conversation' })
  @ApiResponse({ status: 200, description: 'Conversation status set to handed off' })
  take(@Request() req, @Param('id') id: string) {
    return this.chatService.takeConversation(id, req.user.tenantId);
  }

  @Post(':id/release')

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.OPERATOR)
  @ApiOperation({ summary: 'Operator hands the conversation back to the AI' })
  @ApiResponse({ status: 200, description: 'Conversation status set to open' })
  release(@Request() req, @Param('id') id: string) {
    return this.chatService.releaseConversation(id, req.user.tenantId);
  }

  @Post(':id/operator')

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.OPERATOR)
  @ApiOperation({ summary: 'Post a human operator reply to a conversation' })
  @ApiResponse({ status: 201, description: 'Operator reply saved' })
  operatorReply(
    @Request() req,
    @Param('id') id: string,
    @Body() dto: OperatorReplyDto,
  ) {
    return this.chatService.operatorReply(id, req.user.tenantId, dto.message);
  }

  @Post(':id/suggest')

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.OPERATOR)
  @ApiOperation({ summary: 'Suggest an AI reply for the operator' })
  @ApiResponse({ status: 200, description: 'AI suggestion' })
  suggestReply(@Request() req, @Param('id') id: string) {
    return this.chatService.suggestReply(id, req.user.tenantId);
  }

  @Get(':id/events')
  @ApiOperation({ summary: 'Server-sent events for a conversation' })
  @ApiResponse({ status: 200, description: 'SSE stream of messages and typing events' })
  async streamEvents(@Request() req, @Param('id') id: string, @Res() res: Response) {
    await this.chatService.getConversationForTenant(id, req.user.tenantId);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const onMessage = (payload: any) => {
      res.write(`data: ${JSON.stringify({ event: 'new-message', ...payload })}
\n`);
    };
    const onTyping = (payload: any) => {
      res.write(`data: ${JSON.stringify({ event: 'typing', ...payload })}
\n`);
    };

    this.chatEvents.onMessage(id, onMessage);
    this.chatEvents.onTyping(id, onTyping);

    res.on('close', () => {
      this.chatEvents.offMessage(id, onMessage);
      this.chatEvents.offTyping(id, onTyping);
      res.end();
    });
  }

  @Post(':id/typing')

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.OPERATOR)
  @ApiOperation({ summary: 'Emit operator typing event' })
  @ApiResponse({ status: 200, description: 'Typing event emitted' })
  operatorTyping(
    @Request() req,
    @Param('id') id: string,
    @Body() body: { who?: string },
  ) {
    this.chatEvents.emitTyping(id, { who: body?.who || 'operator' });
    return { ok: true };
  }

  @Post('stream')

  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.OPERATOR)
  @ApiOperation({ summary: 'Send a message and stream the reply as SSE' })
  @ApiResponse({ status: 200, description: 'Server-sent events with reply chunks' })
  async stream(
    @Request() req,
    @Body() dto: SendMessageDto,
    @Res() res: Response,
  ) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    let metaSent = false;
    const writeMeta = (meta: Record<string, any>) => {
      if (metaSent) return;
      metaSent = true;
      res.write(`data: ${JSON.stringify({ meta })}\n\n`);
    };

    const result = await this.chatService.sendMessage(
      req.user.tenantId,
      dto.agentId,
      dto.message,
      dto.conversationId,
      dto.visitorId,
      dto.captureLead,
      undefined,
      dto.regionContext as any,
      undefined,
      undefined,
      {
        onMeta: (meta) => writeMeta({ conversationId: meta.conversationId }),
        onToken: (chunk) => {
          res.write(`data: ${JSON.stringify({ chunk })}\n\n`);
        },
      },
    );

    writeMeta({ conversationId: result.conversationId, leadId: result.leadId, flow: result.flow, funnelStage: result.funnelStage, intentScore: result.intentScore, region: result.region });
    res.write(`data: ${JSON.stringify({ done: true, reply: result.reply })}\n\n`);
    res.end();
  }
}
