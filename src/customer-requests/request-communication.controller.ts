import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { Permissions } from '../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { CurrentPortalPrincipal } from '../customer-access/current-portal-principal.decorator';
import { PortalJwtAuthGuard } from '../customer-access/portal-jwt-auth.guard';
import type { PortalPrincipal } from '../customer-access/portal-principal';
import { RequestCommunicationService } from './request-communication.service';
import { CreateInternalRequestMessageDto, CreateRequestMessageDto, ReadRequestMessagesDto, RequestCommunicationActionDto, RequestCommunicationPageDto, RequestMessageDto, RequestMessagesResponseDto } from './dto/request-communication.dto';

@Controller('portal/requests') @UseGuards(PortalJwtAuthGuard)
export class PortalRequestCommunicationController {
  constructor(private readonly service: RequestCommunicationService) {}
  @Get(':id/messages') @ApiOkResponse({ type: RequestMessagesResponseDto }) async messages(@Param('id') id: string, @Query() q: RequestCommunicationPageDto, @CurrentPortalPrincipal() p: PortalPrincipal) { return { success: true, data: await this.service.messages(id, q, { portal: p }) }; }
  @Post(':id/messages') @Throttle({ default: { limit: 20, ttl: 60000 } }) @ApiCreatedResponse({ type: RequestMessageDto })
  post(@Param('id') id: string, @Body() dto: CreateRequestMessageDto, @CurrentPortalPrincipal() p: PortalPrincipal) { return this.service.post(id, dto, { portal: p }); }
  @Get(':id/timeline') async timeline(@Param('id') id: string, @Query() q: RequestCommunicationPageDto, @CurrentPortalPrincipal() p: PortalPrincipal) { return { success: true, data: await this.service.timeline(id, q, { portal: p }) }; }
  @Post(':id/read') read(@Param('id') id: string, @Body() dto: ReadRequestMessagesDto, @CurrentPortalPrincipal() p: PortalPrincipal) { return this.service.markRead(id, dto.position, p); }
  @Post(':id/confirm-resolution') confirm(@Param('id') id: string, @Body() dto: RequestCommunicationActionDto, @CurrentPortalPrincipal() p: PortalPrincipal) { return this.service.post(id, dto, { portal: p }, 'CLOSED'); }
  @Post(':id/reopen') reopen(@Param('id') id: string, @Body() dto: RequestCommunicationActionDto, @CurrentPortalPrincipal() p: PortalPrincipal) { return this.service.post(id, dto, { portal: p }, 'REOPENED'); }
}
@Controller('customer-requests') @UseGuards(JwtAuthGuard, PermissionsGuard)
export class InternalRequestCommunicationController {
  constructor(private readonly service: RequestCommunicationService) {}
  @Get(':id/messages') @ApiOkResponse({ type: RequestMessagesResponseDto }) @Permissions('customer-request:view') async messages(@Param('id') id: string, @Query() q: RequestCommunicationPageDto, @CurrentUser() user: CurrentUserPayload) { return { success: true, data: await this.service.messages(id, q, { internal: user }) }; }
  @Get(':id/timeline') @Permissions('customer-request:view') async timeline(@Param('id') id: string, @Query() q: RequestCommunicationPageDto, @CurrentUser() user: CurrentUserPayload) { return { success: true, data: await this.service.timeline(id, q, { internal: user }) }; }
  @Post(':id/messages') @Permissions('customer-request:manage') @Throttle({ default: { limit: 20, ttl: 60000 } })
  post(@Param('id') id: string, @Body() dto: CreateInternalRequestMessageDto, @CurrentUser() user: CurrentUserPayload) { return this.service.post(id, dto, { internal: user }); }
  @Post(':id/request-information') @Permissions('customer-request:manage') information(@Param('id') id: string, @Body() dto: RequestCommunicationActionDto, @CurrentUser() user: CurrentUserPayload) { return this.service.post(id, dto, { internal: user }, 'INFORMATION_REQUESTED'); }
  @Post(':id/resolve') @Permissions('customer-request:manage') resolve(@Param('id') id: string, @Body() dto: RequestCommunicationActionDto, @CurrentUser() user: CurrentUserPayload) { return this.service.post(id, dto, { internal: user }, 'RESOLVED'); }
}
@Controller('portal/notifications') @UseGuards(PortalJwtAuthGuard)
export class PortalRequestNotificationsController {
  constructor(private readonly service: RequestCommunicationService) {}
  @Get() async list(@Query() q: RequestCommunicationPageDto, @CurrentPortalPrincipal() p: PortalPrincipal) { return { success: true, data: await this.service.notifications(q, p) }; }
  @Get('unread-count') count(@CurrentPortalPrincipal() p: PortalPrincipal) { return this.service.notifications({}, p, true); }
  @Post('read-all') readAll(@CurrentPortalPrincipal() p: PortalPrincipal) { return this.service.readNotification(null, p); }
  @Post(':id/read') read(@Param('id') id: string, @CurrentPortalPrincipal() p: PortalPrincipal) { return this.service.readNotification(id, p); }
}
