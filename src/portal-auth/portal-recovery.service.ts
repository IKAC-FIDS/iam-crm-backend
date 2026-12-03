import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthSessionAudience, CustomerMembershipStatus, UserPrincipalType } from '@prisma/client';
import { createHash } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { PortalRecoveryLinkDto } from './dto/portal-recovery-link.dto';

const audience = 'portal-password-recovery';
const fingerprint = (hash: string) => createHash('sha256').update(hash).digest('hex');

@Injectable()
export class PortalRecoveryService {
  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService, private readonly config: ConfigService,
    private readonly email: EmailService, private readonly audit: AuditLogService) {}

  async send(companyId: string, organizationId: string, membershipId: string, actorId: string) {
    const { membership, recoveryUrl } = await this.issueLink(companyId, organizationId, membershipId);
    await this.email.send(organizationId, { to: membership.user.email, subject: 'بازیابی رمز عبور پرتال نشان', text: `برای تعیین رمز جدید حساب پرتال از پیوند زیر استفاده کنید:\n${recoveryUrl}\nاین پیوند تا ۳۰ دقیقه معتبر است و پس از تغییر رمز قابل استفاده نیست. اگر درخواست بازیابی نداشته‌اید، این پیام را نادیده بگیرید.` });
    await this.audit.record({ actorId, organizationId, entityType: 'customer-membership', entityId: membershipId, action: 'customer.password_recovery_sent' });
    return { success: true };
  }

  async generateLink(companyId: string, organizationId: string, membershipId: string, reason: string, actor: CurrentUserPayload): Promise<PortalRecoveryLinkDto> {
    if (actor.role !== 'ADMIN') throw new ForbiddenException('فقط ادمین داخلی سامانه می‌تواند لینک بازیابی دستی دریافت کند');
    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
    if (trimmedReason.length < 10 || trimmedReason.length > 1000) throw new BadRequestException('دلیل بازیابی باید بین ۱۰ تا ۱۰۰۰ کاراکتر باشد');
    const { membership, recoveryUrl, expiresAt } = await this.issueLink(companyId, organizationId, membershipId);
    await this.audit.record({ actorId: actor.userId, organizationId, entityType: 'customer-membership', entityId: membershipId, action: 'customer.password_recovery_link_generated', metadata: { companyId, userId: membership.user.id, recipientFingerprint: fingerprint(membership.user.email.toLowerCase()), reason: trimmedReason, emailRequested: false } });
    return { recoveryUrl, email: membership.user.email, expiresAt };
  }

  private async issueLink(companyId: string, organizationId: string, membershipId: string) {
    const membership = await this.prisma.customerCompanyMembership.findFirst({ where: { id: membershipId, companyId, organizationId }, include: { user: true, company: true } });
    if (!membership) throw new NotFoundException('عضو پرتال یافت نشد');
    const { user, company } = membership;
    if (membership.status !== CustomerMembershipStatus.ACTIVE || !user.isActive || user.principalType !== UserPrincipalType.CUSTOMER || !company.portalEnabled || company.archivedAt) throw new ConflictException('بازیابی رمز فقط برای عضو فعال یک پرتال فعال امکان‌پذیر است');
    const token = await this.jwt.signAsync({ sub: user.id, membershipId, companyId, organizationId, version: fingerprint(user.passwordHash) }, { audience, expiresIn: '30m' });
    const base = this.config.get<string>('FRONTEND_URL', 'http://localhost:5173').replace(/\/$/, '');
    return { membership, recoveryUrl: `${base}/portal/reset-password/${encodeURIComponent(token)}`, expiresAt: new Date(Date.now() + 30 * 60 * 1000) };
  }

  async reset(token: string, password: string) {
    let payload: { sub: string; membershipId: string; companyId: string; organizationId: string; version: string };
    try { payload = await this.jwt.verifyAsync(token, { audience, algorithms: ['HS256'] }); }
    catch { throw new UnauthorizedException('لینک بازیابی نامعتبر یا منقضی است؛ لینک جدید درخواست کنید'); }
    if (![payload.sub, payload.membershipId, payload.companyId, payload.organizationId, payload.version].every(value => typeof value === 'string' && value.length > 0)) throw new UnauthorizedException('لینک بازیابی نامعتبر است');
    const hash = await bcrypt.hash(password, 12);
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id"=${payload.sub} FOR UPDATE`;
      const membership = await tx.customerCompanyMembership.findFirst({ where: { id: payload.membershipId, userId: payload.sub, companyId: payload.companyId, organizationId: payload.organizationId, status: CustomerMembershipStatus.ACTIVE, company: { portalEnabled: true, archivedAt: null } }, include: { user: true } });
      const user = membership?.user;
      if (!user || !user.isActive || user.principalType !== UserPrincipalType.CUSTOMER || fingerprint(user.passwordHash) !== payload.version) throw new UnauthorizedException('لینک بازیابی نامعتبر، استفاده‌شده یا دسترسی حساب غیرفعال است');
      const changed = await tx.user.updateMany({ where: { id: user.id, passwordHash: user.passwordHash, isActive: true, principalType: UserPrincipalType.CUSTOMER }, data: { passwordHash: hash } });
      if (changed.count !== 1) throw new UnauthorizedException('لینک بازیابی قبلاً استفاده شده است');
      await tx.refreshSession.updateMany({ where: { userId: user.id, audience: AuthSessionAudience.PORTAL, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'PORTAL_PASSWORD_RESET' } });
      await this.audit.record({ actorId: user.id, organizationId: payload.organizationId, entityType: 'customer-membership', entityId: payload.membershipId, action: 'customer.password_reset' }, tx);
    });
    return { success: true };
  }
}
