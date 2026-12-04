import { Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CustomerAccessService } from '../customer-access/customer-access.service';
import { NotificationCoreService } from '../notification-core/notification-core.service';
import { NOTIFICATION_EVENT_CATALOG } from '../notification-core/notification-core.catalog';
import { EmailService } from '../email/email.service';
import { ConfigService } from '@nestjs/config';

export type RequestEventKind = keyof typeof NOTIFICATION_EVENT_CATALOG.CUSTOMER_REQUEST;
export const requestEventLabel: Record<RequestEventKind, string> = {
  SUBMITTED: 'درخواست ثبت شد', MESSAGE: 'پیام جدید مشتری', RESPONSE: 'پاسخ جدید پشتیبانی', INFORMATION_REQUESTED: 'درخواست اطلاعات تکمیلی', CUSTOMER_RESPONSE: 'پاسخ مشتری دریافت شد', STATUS_CHANGED: 'وضعیت درخواست تغییر کرد', RESOLVED: 'نتیجه درخواست اعلام شد', REOPENED: 'درخواست بازگشایی شد', CLOSED: 'درخواست بسته شد',
};

@Injectable()
export class RequestCommunicationEventsService {
  constructor(private readonly prisma: PrismaService, private readonly core: NotificationCoreService, private readonly email: EmailService, private readonly access: CustomerAccessService, private readonly config: ConfigService) {}

  async record(tx: Prisma.TransactionClient, request: { id: string; organizationId: string; companyId: string; creatorMembershipId: string }, kind: RequestEventKind, eventKey: string, actorId: string) {
    const shared = await tx.customerRequestShare.findMany({ where: { requestId: request.id, organizationId: request.organizationId, companyId: request.companyId, revokedAt: null }, select: { membershipId: true } });
    const recipients = await tx.customerCompanyMembership.findMany({ where: { organizationId: request.organizationId, companyId: request.companyId, status: 'ACTIVE', user: { isActive: true, principalType: 'CUSTOMER', id: { not: actorId } }, organization: { status: 'ACTIVE' }, company: { portalEnabled: true, archivedAt: null }, OR: [{ id: request.creatorMembershipId }, { role: 'CUSTOMER_ADMIN' }, { id: { in: shared.map(row => row.membershipId) } }] }, select: { id: true } });
    if (recipients.length) await tx.customerRequestNotification.createMany({ data: recipients.map(recipient => ({ organizationId: request.organizationId, companyId: request.companyId, requestId: request.id, membershipId: recipient.id, kind, eventKey })), skipDuplicates: true });
  }

  async emit(requestId: string, kind: RequestEventKind, eventKey: string, actorId: string) {
    // Called after commit. No message bodies or attachment details enter the generic event bus.
    try {
      const request = await this.prisma.customerRequest.findUniqueOrThrow({ where: { id: requestId }, select: { organizationId: true, companyId: true, assignedToId: true, company: { select: { ownerId: true } } } });
      await this.core.publishDomainEvent({ organizationId: request.organizationId, eventName: NOTIFICATION_EVENT_CATALOG.CUSTOMER_REQUEST[kind], aggregateType: 'CUSTOMER_REQUEST', aggregateId: requestId, actorId, idempotencyKey: `customer-request:${eventKey}`, payload: { companyId: request.companyId, assigneeUserIds: request.assignedToId ? [request.assignedToId] : [], ownerUserId: request.company.ownerId } });
    } catch { /* Domain action has committed; delivery must not change its outcome. */ }
  }

  @Interval(60000)
  async sendPendingEmails() {
    const rows = await this.prisma.customerRequestNotification.findMany({ where: { emailState: 'PENDING' }, orderBy: { createdAt: 'asc' }, take: 25 });
    for (const notification of rows) {
      const claimed = await this.prisma.customerRequestNotification.updateMany({ where: { id: notification.id, emailState: 'PENDING' }, data: { emailState: 'SENDING' } });
      if (!claimed.count) continue;
      try {
        const member = await this.prisma.customerCompanyMembership.findFirst({ where: { id: notification.membershipId, companyId: notification.companyId, organizationId: notification.organizationId }, select: { userId: true } });
        if (!member) throw new Error('ineligible');
        const eligible = await this.access.resolve(member.userId, notification.membershipId);
        const request = await this.prisma.customerRequest.findFirst({ where: { id: notification.requestId, organizationId: eligible.organizationId, companyId: eligible.companyId, OR: [{ creatorMembershipId: eligible.id }, ...(eligible.role === 'CUSTOMER_ADMIN' ? [{}] : []), { shares: { some: { membershipId: eligible.id, revokedAt: null } } }] }, select: { id: true } });
        if (!request) throw new Error('ineligible');
        const base = this.config.get<string>('FRONTEND_URL', 'http://localhost:5173').replace(/\/$/, '');
        const result = await this.email.send(notification.organizationId, { to: eligible.user.email, subject: 'به‌روزرسانی درخواست خدمات نشان', text: `${requestEventLabel[notification.kind as RequestEventKind] || 'درخواست به‌روز شد'}\n${base}/portal/requests/${request.id}` });
        const sent = result?.accepted?.some(address => String(address).toLowerCase() === eligible.user.email.toLowerCase());
        await this.prisma.customerRequestNotification.update({ where: { id: notification.id }, data: { emailState: sent ? 'SENT' : 'FAILED' } });
      } catch { await this.prisma.customerRequestNotification.updateMany({ where: { id: notification.id, emailState: 'SENDING' }, data: { emailState: 'FAILED' } }); }
    }
  }
}
