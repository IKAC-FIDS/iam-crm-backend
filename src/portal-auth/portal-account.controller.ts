import { Body, Controller, Delete, Get, HttpCode, Param, Post, Res, UseGuards } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { clearPortalRefreshToken } from '../common/cookies/portal-refresh-token-cookie';
import { CookieOriginGuard } from '../common/guards/cookie-origin.guard';
import { CurrentPortalPrincipal } from '../customer-access/current-portal-principal.decorator';
import { PortalJwtAuthGuard } from '../customer-access/portal-jwt-auth.guard';
import type { PortalPrincipal } from '../customer-access/portal-principal';
import { PortalAuthService } from './portal-auth.service';
import { ChangePortalPasswordDto, PortalAccountDto, PortalSessionDto, PortalSessionRevocationDto } from './dto/portal-account.dto';

@Controller('portal/account')
@UseGuards(CookieOriginGuard, PortalJwtAuthGuard)
export class PortalAccountController {
  constructor(private readonly auth: PortalAuthService) {}
  @Get() @ApiOkResponse({ type: PortalAccountDto })
  account(@CurrentPortalPrincipal() principal: PortalPrincipal): Promise<PortalAccountDto> { return this.auth.account(principal); }
  @Get('sessions') @ApiOkResponse({ type: [PortalSessionDto] })
  sessions(@CurrentPortalPrincipal() principal: PortalPrincipal): Promise<PortalSessionDto[]> { return this.auth.portalSessions(principal); }
  @Delete('sessions/:sessionId')
  @ApiOkResponse({ type: PortalSessionRevocationDto })
  async revoke(@Param('sessionId') sessionId: string, @CurrentPortalPrincipal() principal: PortalPrincipal, @Res({ passthrough: true }) res: Response): Promise<PortalSessionRevocationDto> {
    const result = await this.auth.revokePortalSession(principal, sessionId);
    if (result.revokedCurrentSession) clearPortalRefreshToken(res);
    return result;
  }
  @Post('password') @HttpCode(200) @Throttle({ default: { limit: 5, ttl: 60000 } })
  async password(@Body() dto: ChangePortalPasswordDto, @CurrentPortalPrincipal() principal: PortalPrincipal, @Res({ passthrough: true }) res: Response) {
    await this.auth.changePortalPassword(principal, dto);
    clearPortalRefreshToken(res);
    return { success: true };
  }
}
