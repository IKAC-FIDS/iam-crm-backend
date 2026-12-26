import { Controller, Query, Delete, Get, Param, Post, Res, StreamableFile, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { ApiBody, ApiConsumes, ApiCreatedResponse } from '@nestjs/swagger';
import { RequestMessageFileDto } from './dto/request-communication.dto';
import type { Response } from 'express';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { Permissions } from '../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { CurrentPortalPrincipal } from '../customer-access/current-portal-principal.decorator';
import { PortalJwtAuthGuard } from '../customer-access/portal-jwt-auth.guard';
import type { PortalPrincipal } from '../customer-access/portal-principal';
import { RequestMessageFilesService } from './request-message-files.service';

function download(file: Awaited<ReturnType<RequestMessageFilesService['download']>>, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  return new StreamableFile(file.stream, { type: 'application/octet-stream', disposition: `attachment; filename="attachment"; filename*=UTF-8''${encodeURIComponent(file.name)}`, length: file.sizeBytes });
}
@Controller('portal/requests/:id/files') @UseGuards(PortalJwtAuthGuard)
export class PortalRequestFilesController {
  constructor(private readonly files: RequestMessageFilesService) {}
  @Post() @Throttle({ default: { limit: 10, ttl: 60000 } }) @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 26214400, files: 1 } }))
  @ApiConsumes('multipart/form-data') @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } }) @ApiCreatedResponse({ type: RequestMessageFileDto })
  upload(@Param('id') id: string, @UploadedFile() file: Express.Multer.File, @CurrentPortalPrincipal() p: PortalPrincipal, @Query("field") field?: string) { return this.files.upload(id, file, { portal: p }, field); }
  @Get(':fileId/download') async download(@Param('id') id: string, @Param('fileId') fileId: string, @CurrentPortalPrincipal() p: PortalPrincipal, @Res({ passthrough: true }) res: Response) { return download(await this.files.download(id, fileId, { portal: p }), res); }
  @Delete(':fileId') remove(@Param('id') id: string, @Param('fileId') fileId: string, @CurrentPortalPrincipal() p: PortalPrincipal) { return this.files.remove(id, fileId, { portal: p }); }
}
@Controller('customer-requests/:id/files') @UseGuards(JwtAuthGuard, PermissionsGuard)
export class InternalRequestFilesController {
  constructor(private readonly files: RequestMessageFilesService) {}
  @Post() @Permissions('customer-request:manage') @Throttle({ default: { limit: 10, ttl: 60000 } }) @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 26214400, files: 1 } }))
  @ApiConsumes('multipart/form-data') @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } }) @ApiCreatedResponse({ type: RequestMessageFileDto })
  upload(@Param('id') id: string, @UploadedFile() file: Express.Multer.File, @CurrentUser() user: CurrentUserPayload) { return this.files.upload(id, file, { internal: user }); }
  @Get(':fileId/download') @Permissions('customer-request:view') async download(@Param('id') id: string, @Param('fileId') fileId: string, @CurrentUser() user: CurrentUserPayload, @Res({ passthrough: true }) res: Response) { return download(await this.files.download(id, fileId, { internal: user }), res); }
  @Delete(':fileId') @Permissions('customer-request:manage') remove(@Param('id') id: string, @Param('fileId') fileId: string, @CurrentUser() user: CurrentUserPayload) { return this.files.remove(id, fileId, { internal: user }); }
}
