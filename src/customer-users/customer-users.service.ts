import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CustomerMembershipStatus, CustomerRole, Prisma, UserPrincipalType } from '@prisma/client';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CustomerAccessService } from '../customer-access/customer-access.service';
import { EmailService } from '../email/email.service';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { EmailDispatchStatus, InvitationMetadataDto, InvitationStatus, IssuedInvitationDto } from './dto/invitation-response.dto';

const invitationSelect = { id: true, normalizedEmail: true, role: true, expiresAt: true, createdAt: true,
  acceptedAt: true, revokedAt: true, replacedByInvitationId: true, emailDispatchStatus: true, emailDispatchFailure: true } as const;
function invitationStatus(row: { acceptedAt: Date | null; revokedAt: Date | null; replacedByInvitationId: string | null; expiresAt: Date }): InvitationStatus {
  return row.acceptedAt ? 'ACCEPTED' : row.replacedByInvitationId ? 'SUPERSEDED' : row.revokedAt ? 'REVOKED' : row.expiresAt <= new Date() ? 'EXPIRED' : 'PENDING';
}
function metadata(row: { id: string; normalizedEmail: string; role: CustomerRole; expiresAt: Date; createdAt: Date; acceptedAt: Date | null; revokedAt: Date | null; replacedByInvitationId: string | null; emailDispatchStatus: string; emailDispatchFailure: string | null }): InvitationMetadataDto {
  return { id: row.id, normalizedEmail: row.normalizedEmail, role: row.role, expiresAt: row.expiresAt, createdAt: row.createdAt,
    status: invitationStatus(row), emailDispatchStatus: row.emailDispatchStatus as EmailDispatchStatus, emailDispatchFailure: row.emailDispatchFailure };
}

@Injectable()
export class CustomerUsersService {
  constructor(private readonly prisma: PrismaService, private readonly access: CustomerAccessService, private readonly audit: AuditLogService, private readonly email: EmailService, private readonly config: ConfigService) {}

  async portalCompanySummary(companyId: string, organizationId: string, role: CustomerRole) {
    const company = await this.access.assertCompany(companyId, organizationId);
    if (!company.portalEnabled) throw new ForbiddenException('دسترسی پرتال این شرکت غیرفعال است');
    return {
      id: company.id,
      legalName: company.legalName,
      brandName: company.brandName,
      role,
    };
  }

  async overview(companyId: string, organizationId: string) {
    const company = await this.access.assertCompany(companyId, organizationId);
    const [memberships, invitations] = await Promise.all([
      this.prisma.customerCompanyMembership.findMany({ where: { companyId, organizationId }, include: { user: { select: { id: true, fullName: true, email: true, isActive: true } } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.customerInvitation.findMany({ where: { companyId, organizationId }, select: invitationSelect, orderBy: { createdAt: 'desc' } }),
    ]);
    return { portalEnabled: company.portalEnabled, portalEnabledAt: company.portalEnabledAt, memberships, invitations: invitations.map(metadata) };
  }

  async setPortalEnabled(companyId: string, organizationId: string, enabled: boolean, actorId: string) {
    const company = await this.access.assertCompany(companyId, organizationId);
    if (company.portalEnabled === enabled) return this.overview(companyId, organizationId);
    await this.prisma.$transaction(async (tx) => {
      await tx.company.update({ where: { id: companyId }, data: { portalEnabled: enabled, portalEnabledAt: enabled ? new Date() : null, portalEnabledById: actorId } });
      if (!enabled) {
        const users = await tx.customerCompanyMembership.findMany({ where: { companyId, organizationId }, select: { userId: true }, orderBy: { userId: 'asc' } });
        for (const { userId } of users) await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id"=${userId} FOR UPDATE`;
        const ids = (await tx.customerCompanyMembership.findMany({ where: { companyId, organizationId }, select: { id: true } })).map(x => x.id);
        if (ids.length) await tx.refreshSession.updateMany({ where: { activeCustomerMembershipId: { in: ids }, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'COMPANY_PORTAL_DISABLED' } });
      }
      await this.audit.record({ actorId, organizationId, entityType: 'company-portal', entityId: companyId, action: enabled ? 'company.portal_enabled' : 'company.portal_disabled', before: { portalEnabled: company.portalEnabled }, after: { portalEnabled: enabled } }, tx);
    });
    return this.overview(companyId, organizationId);
  }

  async invite(companyId: string, organizationId: string, email: string, role: CustomerRole, actorId: string): Promise<IssuedInvitationDto> {
    const company = await this.access.assertCompany(companyId, organizationId);
    if (!company.portalEnabled) throw new ConflictException('ابتدا دسترسی پرتال شرکت را فعال کنید');
    const normalizedEmail = this.normalize(email);
    const existingUser = await this.prisma.user.findUnique({ where: { normalizedEmail } });
    if (existingUser?.principalType === UserPrincipalType.INTERNAL) throw new ConflictException('این ایمیل متعلق به کاربر داخلی سامانه است');
    if (existingUser) {
      const membership = await this.prisma.customerCompanyMembership.findUnique({ where: { companyId_userId: { companyId, userId: existingUser.id } } });
      if (membership?.status === CustomerMembershipStatus.ACTIVE) throw new ConflictException('این کاربر هم‌اکنون عضو فعال شرکت است');
    }
    const rawToken = randomBytes(48).toString('base64url');
    const id = randomUUID();
    const now = new Date();
    const invitationUrl = this.invitationUrl(rawToken);
    const invitation = await this.prisma.$transaction(async (tx) => {
      await this.lockCompany(tx, companyId, organizationId);
      const activeMember = await tx.customerCompanyMembership.findFirst({ where: { companyId, organizationId, status: CustomerMembershipStatus.ACTIVE, user: { normalizedEmail } }, select: { id: true } });
      if (activeMember) throw new ConflictException('این کاربر هم‌اکنون عضو فعال شرکت است');
      const pending = await tx.customerInvitation.findMany({ where: { companyId, organizationId, normalizedEmail, acceptedAt: null, revokedAt: null, replacedByInvitationId: null } });
      if (pending.length) {
        const claimed = await tx.customerInvitation.updateMany({ where: { id: { in: pending.map(x => x.id) }, acceptedAt: null, revokedAt: null, replacedByInvitationId: null }, data: { revokedAt: now, replacedByInvitationId: id } });
        if (claimed.count !== pending.length) throw new ConflictException('دعوت قبلی تغییر کرده است؛ فهرست را تازه‌سازی کنید');
      }
      const created = await tx.customerInvitation.create({ data: { id, organizationId, companyId, normalizedEmail, role, tokenHash: createHash('sha256').update(rawToken).digest('hex'), invitedById: actorId, expiresAt: new Date(now.getTime() + 72 * 60 * 60 * 1000) } });
      await this.audit.record({ actorId, organizationId, entityType: 'customer-invitation', entityId: created.id, action: 'customer.invited', metadata: { companyId, recipientFingerprint: createHash('sha256').update(normalizedEmail).digest('hex'), role } }, tx);
      return created;
    });
    return this.dispatch(invitation, invitationUrl, company.brandName || company.legalName, actorId);
  }

  async resend(companyId: string, organizationId: string, invitationId: string, actorId: string): Promise<IssuedInvitationDto> {
    return this.replace(companyId, organizationId, invitationId, actorId, true);
  }

  async generateLink(companyId: string, organizationId: string, invitationId: string, actorId: string): Promise<IssuedInvitationDto> {
    return this.replace(companyId, organizationId, invitationId, actorId, false);
  }

  private invitationUrl(token: string) {
    const base = this.config.get<string>('FRONTEND_URL', 'http://localhost:5173').replace(/\/$/, '');
    return `${base}/portal/invitation/${encodeURIComponent(token)}`;
  }

  private async lockCompany(tx: Prisma.TransactionClient, companyId: string, organizationId: string) {
    await tx.$queryRaw`SELECT "id" FROM "companies" WHERE "id"=${companyId} AND "organizationId"=${organizationId} FOR NO KEY UPDATE`;
    const company = await tx.company.findFirst({ where: { id: companyId, organizationId, archivedAt: null, portalEnabled: true } });
    if (!company) throw new ConflictException('پرتال شرکت فعال یا در دسترس نیست');
    return company;
  }

  private async replace(companyId: string, organizationId: string, invitationId: string, actorId: string, sendEmail: boolean): Promise<IssuedInvitationDto> {
    const rawToken = randomBytes(48).toString('base64url');
    const invitationUrl = this.invitationUrl(rawToken);
    const { invitation, company } = await this.prisma.$transaction(async tx => {
      const company = await this.lockCompany(tx, companyId, organizationId);
      const current = await tx.customerInvitation.findFirst({ where: { id: invitationId, companyId, organizationId } });
      if (!current) throw new NotFoundException('دعوت‌نامه یافت نشد');
      if (invitationStatus(current) !== 'PENDING') throw new ConflictException('فقط دعوت‌نامه معتبر در انتظار پذیرش قابل جایگزینی است؛ برای دعوت منقضی، دعوت‌نامه جدید صادر کنید');
      const now = new Date();
      const id = randomUUID();
      // Conditional claim also serializes with invitation acceptance, which does not hold the company lock.
      const claimed = await tx.customerInvitation.updateMany({ where: { id: current.id, companyId, organizationId, acceptedAt: null, revokedAt: null, replacedByInvitationId: null, expiresAt: { gt: now } }, data: { revokedAt: now, replacedByInvitationId: id } });
      if (claimed.count !== 1) throw new ConflictException('دعوت‌نامه تغییر کرده است؛ فهرست را تازه‌سازی کنید');
      const invitation = await tx.customerInvitation.create({ data: { id, companyId, organizationId, normalizedEmail: current.normalizedEmail, role: current.role, invitedById: current.invitedById, expiresAt: current.expiresAt, tokenHash: createHash('sha256').update(rawToken).digest('hex') } });
      await this.audit.record({ actorId, organizationId, entityType: 'customer-invitation', entityId: id, action: sendEmail ? 'customer.invitation_resent' : 'customer.invitation_link_generated', metadata: { companyId, previousInvitationId: current.id, recipientFingerprint: createHash('sha256').update(current.normalizedEmail).digest('hex'), role: current.role, emailRequested: sendEmail } }, tx);
      return { invitation, company };
    });
    if (sendEmail) return this.dispatch(invitation, invitationUrl, company.brandName || company.legalName, actorId);
    return { ...metadata(invitation), email: invitation.normalizedEmail, invitationUrl };
  }

  private async dispatch(invitation: Parameters<typeof metadata>[0] & { organizationId: string; companyId: string }, invitationUrl: string, companyName: string, actorId: string): Promise<IssuedInvitationDto> {
    let emailDispatchStatus: EmailDispatchStatus = 'FAILED';
    try {
      const result = await this.email.send(invitation.organizationId, { to: invitation.normalizedEmail, subject: `دعوت به پرتال ${companyName}`, text: `برای فعال‌سازی حساب پرتال از این پیوند استفاده کنید:\n${invitationUrl}\nاعتبار پیوند تا ${invitation.expiresAt.toISOString()} است. این لینک محرمانه است.` });
      // SMTP acceptance is dispatch confirmation, not evidence of inbox delivery.
      if (result.accepted?.some(address => String(address).toLowerCase() === invitation.normalizedEmail)) emailDispatchStatus = 'SENT';
    } catch { /* Never log SMTP exceptions: they may contain credentials, recipients or message bodies. */ }
    const emailDispatchFailure = emailDispatchStatus === 'FAILED' ? 'ارسال ایمیل تأیید نشد؛ دعوت‌نامه همچنان معتبر است و می‌توان لینک را دستی به اشتراک گذاشت.' : null;
    const updated = await this.prisma.customerInvitation.update({ where: { id: invitation.id }, data: { emailDispatchStatus, emailDispatchFailure } });
    await this.audit.record({ actorId, organizationId: invitation.organizationId, entityType: 'customer-invitation', entityId: invitation.id, action: emailDispatchStatus === 'FAILED' ? 'customer.invitation_email_failed' : 'customer.invitation_email_sent', metadata: { companyId: invitation.companyId, recipientFingerprint: createHash('sha256').update(invitation.normalizedEmail).digest('hex'), emailDispatchStatus } });
    return { ...metadata(updated), email: invitation.normalizedEmail, invitationUrl };
  }

  async revokeInvitation(companyId: string, organizationId: string, invitationId: string, actorId: string) {
    const current = await this.prisma.customerInvitation.findFirst({ where: { id: invitationId, companyId, organizationId }, select: { normalizedEmail: true } });
    const result = await this.prisma.customerInvitation.updateMany({ where: { id: invitationId, companyId, organizationId, acceptedAt: null, revokedAt: null, replacedByInvitationId: null }, data: { revokedAt: new Date() } });
    if (!result.count) throw new NotFoundException('Invitation not found');
    await this.audit.record({ actorId, organizationId, entityType: 'customer-invitation', entityId: invitationId, action: 'customer.invitation_revoked', metadata: { companyId, recipientFingerprint: createHash('sha256').update(current?.normalizedEmail ?? '').digest('hex') } });
    return { success: true };
  }

  async updateMembership(companyId: string, organizationId: string, membershipId: string, input: { role?: CustomerRole; status?: CustomerMembershipStatus }, actorId: string, customerActor = false) {
    if (input.status === CustomerMembershipStatus.INVITED) throw new BadRequestException('Invalid membership status');
    const membership = await this.prisma.customerCompanyMembership.findFirst({ where: { id: membershipId, companyId, organizationId } });
    if (!membership) throw new NotFoundException('Membership not found');
    if (customerActor && input.status === CustomerMembershipStatus.REVOKED && membership.userId === actorId) throw new ForbiddenException('نمی‌توانید دسترسی خود را لغو کنید');
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id"=${membership.userId} FOR UPDATE`;
      const removesAdmin = membership.role === CustomerRole.CUSTOMER_ADMIN && membership.status === CustomerMembershipStatus.ACTIVE && (input.role === CustomerRole.CUSTOMER_USER || (input.status && input.status !== CustomerMembershipStatus.ACTIVE));
      if (removesAdmin) await this.assertAnotherAdmin(tx, companyId, membership.id);
      const now = new Date();
      await tx.customerCompanyMembership.update({ where: { id: membership.id }, data: { ...(input.role && { role: input.role }), ...(input.status && { status: input.status, activatedAt: input.status === CustomerMembershipStatus.ACTIVE ? now : membership.activatedAt, suspendedAt: input.status === CustomerMembershipStatus.SUSPENDED ? now : null, revokedAt: input.status === CustomerMembershipStatus.REVOKED ? now : null }) } });
      if (input.status && input.status !== CustomerMembershipStatus.ACTIVE) await tx.refreshSession.updateMany({ where: { activeCustomerMembershipId: membership.id, revokedAt: null }, data: { revokedAt: now, revokedReason: `CUSTOMER_MEMBERSHIP_${input.status}` } });
      await this.audit.record({ actorId, organizationId, entityType: 'customer-membership', entityId: membership.id, action: 'customer.membership_updated', before: { role: membership.role, status: membership.status }, after: input }, tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return this.overview(companyId, organizationId);
  }

  async adminRevokeMembership(companyId: string, organizationId: string, membershipId: string, reason: string, actor: CurrentUserPayload) {
    if (actor.role !== 'ADMIN') throw new ForbiddenException('فقط ادمین داخلی سامانه مجاز به حذف عضویت با ثبت دلیل است');
    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
    if (trimmedReason.length < 10 || trimmedReason.length > 1000) throw new BadRequestException('دلیل حذف عضویت باید بین ۱۰ تا ۱۰۰۰ کاراکتر باشد');
    await this.access.assertCompany(companyId, organizationId);
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "companies" WHERE "id"=${companyId} AND "organizationId"=${organizationId} FOR NO KEY UPDATE`;
      const membership = await tx.customerCompanyMembership.findFirst({ where: { id: membershipId, companyId, organizationId }, include: { user: { select: { normalizedEmail: true, email: true } } } });
      if (!membership) throw new NotFoundException('عضو پرتال یافت نشد');
      await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id"=${membership.userId} FOR UPDATE`;
      if (membership.status === CustomerMembershipStatus.REVOKED) throw new ConflictException('عضویت این کاربر قبلاً لغو شده است');
      const now = new Date();
      await tx.customerCompanyMembership.update({ where: { id: membership.id }, data: { status: CustomerMembershipStatus.REVOKED, revokedAt: now, suspendedAt: null } });
      await tx.refreshSession.updateMany({ where: { activeCustomerMembershipId: membership.id, revokedAt: null }, data: { revokedAt: now, revokedReason: 'ADMIN_CUSTOMER_MEMBERSHIP_REVOKED' } });
      const invitations = await tx.customerInvitation.updateMany({ where: { companyId, organizationId, normalizedEmail: membership.user.normalizedEmail ?? this.normalize(membership.user.email), acceptedAt: null, revokedAt: null, replacedByInvitationId: null }, data: { revokedAt: now } });
      await this.audit.record({ actorId: actor.userId, organizationId, entityType: 'customer-membership', entityId: membership.id, action: 'customer.membership_admin_revoked', before: { role: membership.role, status: membership.status }, after: { role: membership.role, status: CustomerMembershipStatus.REVOKED }, metadata: { companyId, userId: membership.userId, reason: trimmedReason, revokedInvitationCount: invitations.count } }, tx);
    });
    return this.overview(companyId, organizationId);
  }

  async activateCustomerAccount(companyId: string, organizationId: string, membershipId: string, reason: string, actor: CurrentUserPayload) {
    if (actor.role !== 'ADMIN') throw new ForbiddenException('فقط ادمین داخلی سامانه می‌تواند حساب مشتری را فعال کند');
    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
    if (trimmedReason.length < 10 || trimmedReason.length > 1000) throw new BadRequestException('دلیل فعال‌سازی باید بین ۱۰ تا ۱۰۰۰ کاراکتر باشد');
    await this.access.assertCompany(companyId, organizationId);
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "companies" WHERE "id"=${companyId} AND "organizationId"=${organizationId} FOR NO KEY UPDATE`;
      const membership = await tx.customerCompanyMembership.findFirst({ where: { id: membershipId, companyId, organizationId, status: CustomerMembershipStatus.ACTIVE }, include: { user: { select: { id: true, isActive: true, principalType: true } } } });
      if (!membership) throw new NotFoundException('عضویت فعال این شرکت یافت نشد؛ ابتدا وضعیت عضویت را بررسی کنید');
      if (membership.user.principalType !== UserPrincipalType.CUSTOMER) throw new ForbiddenException('این عملیات فقط برای حساب مشتری مجاز است');
      const changed = await tx.user.updateMany({ where: { id: membership.userId, principalType: UserPrincipalType.CUSTOMER, isActive: false }, data: { isActive: true } });
      if (changed.count !== 1) throw new ConflictException('حساب قبلاً فعال شده یا تغییر کرده است؛ فهرست را تازه‌سازی کنید');
      // Do not retain old refresh sessions after administrative reactivation.
      await tx.refreshSession.updateMany({ where: { userId: membership.userId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'CUSTOMER_ACCOUNT_REACTIVATED' } });
      await this.audit.record({ actorId: actor.userId, organizationId, entityType: 'user', entityId: membership.userId, action: 'customer.account_reactivated', before: { isActive: false }, after: { isActive: true }, metadata: { companyId, membershipId, reason: trimmedReason, sharedAccount: true } }, tx);
    });
    return this.overview(companyId, organizationId);
  }

  private async assertAnotherAdmin(tx: Prisma.TransactionClient, companyId: string, excludedId: string) {
    const count = await tx.customerCompanyMembership.count({ where: { companyId, id: { not: excludedId }, role: CustomerRole.CUSTOMER_ADMIN, status: CustomerMembershipStatus.ACTIVE } });
    if (!count) throw new ConflictException('آخرین مدیر فعال پرتال را نمی‌توان حذف، تعلیق یا تنزل داد');
  }
  private normalize(email: string) { return email.trim().toLowerCase(); }
}
