import { Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { CustomerAccessService } from './customer-access.service';

interface Payload {
  sid?: string;
  role?: string;
  passwordVersion?: string;
  sub?: string;
  email?: string;
  principalType?: string;
  customerMembershipId?: string;
}

@Injectable()
export class PortalJwtStrategy extends PassportStrategy(Strategy, 'portal-jwt') {
  constructor(config: ConfigService, private readonly access: CustomerAccessService, private readonly prisma: PrismaService) {
    const secret = config.get<string>('JWT_SECRET');
    if (!secret) throw new Error('JWT_SECRET is not configured');
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: secret,
      audience: 'neshane-op-portal',
    });
  }

  async validate(payload: Payload) {
    if (!payload.sub || !payload.sid || !payload.email || payload.principalType !== 'CUSTOMER' || !payload.customerMembershipId) {
      throw new UnauthorizedException('Invalid portal token');
    }
    const membership = await this.access.resolve(payload.sub, payload.customerMembershipId);
    if (payload.role !== membership.role) throw new UnauthorizedException('Portal authorization changed');
    const activeSession = await this.prisma.refreshSession.findFirst({ where: { userId: payload.sub, audience: 'PORTAL', portalSessionId: payload.sid, activeCustomerMembershipId: membership.id, revokedAt: null, expiresAt: { gt: new Date() } }, select: { id: true } });
    if (!activeSession) throw new UnauthorizedException('Portal session revoked or company context changed');
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub }, select: { passwordHash: true } });
    if (!user || !payload.passwordVersion || payload.passwordVersion !== createHash('sha256').update(user.passwordHash).digest('hex')) throw new UnauthorizedException('رمز حساب تغییر کرده است؛ دوباره وارد شوید');
    return {
      userId: membership.userId,
      sessionId: payload.sid,
      email: membership.user.email,
      principalType: 'CUSTOMER' as const,
      organizationId: membership.organizationId,
      companyId: membership.companyId,
      membershipId: membership.id,
      role: membership.role,
    };
  }
}
