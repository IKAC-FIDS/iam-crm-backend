import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { getCurrentOrganizationId } from '../common/tenant/tenant-scope.util';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import type { PortalPrincipal } from '../customer-access/portal-principal';
import { CustomerRequestsService } from './customer-requests.service';
import { assertCustomerRequestTransition, allowedCustomerRequestTransitions } from './customer-request-lifecycle';
import { communicationOpen, mayCustomerReply, portalMessagePredicate } from './customer-request-communication.policy';
import { CreateInternalRequestMessageDto, CreateRequestMessageDto, RequestCommunicationActionDto, RequestCommunicationPageDto, RequestMessageDto } from './dto/request-communication.dto';
import { RequestCommunicationEventsService, RequestEventKind, requestEventLabel } from './request-communication-events.service';

export type RequestActor = { portal: PortalPrincipal; internal?: never } | { internal: CurrentUserPayload; portal?: never };
export const safeRequestFileSelect = { id: true, name: true, mimeType: true, sizeBytes: true } as const;
const safeMessageSelect = { id: true, position: true, authorName: true, principalType: true, visibility: true, kind: true, body: true, createdAt: true, files: { where: { deletedAt: null }, select: safeRequestFileSelect } } as const;

@Injectable()
export class RequestCommunicationService {
  constructor(private readonly prisma: PrismaService, private readonly requests: CustomerRequestsService, private readonly audit: AuditLogService, private readonly events: RequestCommunicationEventsService) {}

  async access(id: string, actor: RequestActor) {
    const request = actor.portal ? await this.requests.portalDetail(id, actor.portal) : await this.requests.internalDetail(id, actor.internal);
    const organizationId = actor.portal ? actor.portal.organizationId : getCurrentOrganizationId(actor.internal!);
    if (!organizationId) throw new ForbiddenException('Organization required');
    const row = await this.prisma.customerRequest.findFirst({ where: { id, organizationId }, select: { id: true, organizationId: true, companyId: true, creatorMembershipId: true, revision: true, status: true } });
    if (!row) throw new NotFoundException('Request not found');
    return { ...row, request };
  }

  private identity(actor: RequestActor) { return actor.portal ? { authorId: actor.portal.userId, membershipId: actor.portal.membershipId, principalType: 'CUSTOMER' as const } : { authorId: actor.internal!.userId, membershipId: null, principalType: 'INTERNAL' as const }; }
  private present(row: Omit<RequestMessageDto, 'position'> & { position: bigint }): RequestMessageDto { return { ...row, position: row.position.toString() }; }

  async messages(id: string, q: RequestCommunicationPageDto, actor: RequestActor) {
    const request = await this.access(id, actor), page = q.page ?? 1, limit = q.limit ?? 20;
    if (request.status === 'DRAFT') throw new ConflictException('گفت‌وگو پس از ارسال نهایی درخواست در دسترس است');
    const where = { requestId: id, organizationId: request.organizationId, companyId: request.companyId, ...(actor.portal ? portalMessagePredicate() : {}) };
    const [rows, total] = await Promise.all([this.prisma.customerRequestMessage.findMany({ where, select: safeMessageSelect, orderBy: { position: 'desc' }, skip: (page - 1) * limit, take: limit }), this.prisma.customerRequestMessage.count({ where })]);
    const actions = this.actions(request, actor);
    let unreadCount = 0, lastReadPosition = '0';
    if (actor.portal) {
      const read = await this.prisma.customerRequestRead.findUnique({ where: { requestId_membershipId: { requestId: id, membershipId: actor.portal.membershipId } } });
      lastReadPosition = (read?.position ?? 0n).toString();
      unreadCount = await this.prisma.customerRequestMessage.count({ where: { ...where, position: { gt: read?.position ?? 0n }, authorId: { not: actor.portal.userId } } });
    }
    return { data: rows.map(row => this.present(row)), meta: { page, limit, total, totalPages: Math.ceil(total / limit) }, allowedActions: actions, revision: request.revision, unreadCount, lastReadPosition };
  }

  actions(request: { status: Parameters<typeof communicationOpen>[0]; creatorMembershipId: string }, actor: RequestActor) {
    const owner = actor.portal && (request.creatorMembershipId === actor.portal.membershipId || actor.portal.role === 'CUSTOMER_ADMIN');
    const transitions = allowedCustomerRequestTransitions(request.status);
    const internalWrite = Boolean(actor.internal?.tenantContext?.permissions.includes('customer-request:manage'));
    return { reply: actor.portal ? mayCustomerReply(request.status, request.creatorMembershipId, actor.portal.membershipId, actor.portal.role) : internalWrite && communicationOpen(request.status), upload: actor.portal ? mayCustomerReply(request.status, request.creatorMembershipId, actor.portal.membershipId, actor.portal.role) : internalWrite && communicationOpen(request.status), requestInformation: internalWrite && transitions.includes('WAITING_FOR_CUSTOMER'), resolve: internalWrite && transitions.includes('RESOLVED'), confirmResolution: Boolean(owner && request.status === 'RESOLVED'), reopen: Boolean(owner && request.status === 'RESOLVED') };
  }

  async post(id: string, dto: CreateRequestMessageDto | CreateInternalRequestMessageDto | RequestCommunicationActionDto, actor: RequestActor, action: 'MESSAGE' | 'INFORMATION_REQUESTED' | 'RESOLVED' | 'CLOSED' | 'REOPENED' = 'MESSAGE'): Promise<RequestMessageDto> {
    const scope = await this.access(id, actor), identity = this.identity(actor);
    const body = dto.body.trim();
    if (!body) throw new BadRequestException('متن پیام الزامی است');
    if (actor.portal && action === 'REOPENED' && body.length < 10) throw new BadRequestException('دلیل ادامه مشکل را با حداقل ۱۰ کاراکتر بنویسید');
    const visibility = actor.portal ? 'CUSTOMER_VISIBLE' : 'visibility' in dto ? dto.visibility : 'CUSTOMER_VISIBLE';
    if (action !== 'MESSAGE' && visibility !== 'CUSTOMER_VISIBLE') throw new BadRequestException('این اقدام نیاز به پیام عمومی دارد');
    const result = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "customer_requests" WHERE "id"=${id} AND "organizationId"=${scope.organizationId} AND "companyId"=${scope.companyId} FOR UPDATE`;
      const request = await tx.customerRequest.findUniqueOrThrow({ where: { id } });
      if (actor.portal) await this.requests.portalDetail(id, actor.portal, tx);
      const previous = await tx.customerRequestMessage.findUnique({ where: { requestId_authorId_clientRequestId: { requestId: id, authorId: identity.authorId, clientRequestId: dto.clientRequestId } }, select: safeMessageSelect });
      if (previous) { if (previous.visibility !== visibility || previous.body !== body || (action !== 'MESSAGE' && previous.kind !== action)) throw new ConflictException('شناسه ارسال قبلاً برای پیام دیگری استفاده شده است'); return { row: previous, event: null }; }
      const allowed = this.actions(request, actor);
      if (!allowed.reply || !communicationOpen(request.status)) throw new ForbiddenException('این درخواست فقط خواندنی است یا مجوز پاسخ ندارید');
      if (action !== 'MESSAGE' && (!('expectedRevision' in dto) || dto.expectedRevision !== request.revision)) throw new ConflictException('وضعیت درخواست تغییر کرده است؛ اطلاعات را تازه‌سازی کنید');
      if ((action === 'INFORMATION_REQUESTED' || action === 'RESOLVED') && actor.portal) throw new ForbiddenException('این اقدام فقط برای کارکنان مجاز است');
      if ((action === 'INFORMATION_REQUESTED' && !allowed.requestInformation) || (action === 'RESOLVED' && !allowed.resolve)) throw new ConflictException('این انتقال در وضعیت فعلی مجاز نیست');
      if ((action === 'CLOSED' || action === 'REOPENED') && (!actor.portal || !allowed.confirmResolution)) throw new ForbiddenException('تأیید یا بازگشایی فقط برای مالک یا مدیر مشتری و درخواست حل‌شده مجاز است');
      let nextStatus = request.status;
      if (action === 'INFORMATION_REQUESTED') nextStatus = 'WAITING_FOR_CUSTOMER';
      else if (action === 'RESOLVED') nextStatus = 'RESOLVED';
      else if (action === 'CLOSED') nextStatus = 'CLOSED';
      else if (action === 'REOPENED' || (actor.portal && request.status === 'WAITING_FOR_CUSTOMER')) nextStatus = 'IN_PROGRESS';
      if (nextStatus !== request.status) assertCustomerRequestTransition(request.status, nextStatus);
      let statusHistoryId: string | null = null;
      if (visibility === 'CUSTOMER_VISIBLE') {
        const changed = await tx.customerRequest.updateMany({ where: { id, revision: request.revision, status: request.status }, data: { revision: { increment: 1 }, status: nextStatus, closedAt: nextStatus === 'CLOSED' ? new Date() : null } });
        if (changed.count !== 1) throw new ConflictException('درخواست هم‌زمان تغییر کرده است');
      }
      if (nextStatus !== request.status) {
        const history = await tx.customerRequestStatusHistory.create({ data: { organizationId: scope.organizationId, companyId: scope.companyId, requestId: id, previousStatus: request.status, newStatus: nextStatus, actorType: identity.principalType, actorId: identity.authorId, customerVisibleExplanation: body } });
        statusHistoryId = history.id;
      }
      const user = await tx.user.findUniqueOrThrow({ where: { id: identity.authorId }, select: { fullName: true } });
      const row = await tx.customerRequestMessage.create({ data: { requestId: id, organizationId: scope.organizationId, companyId: scope.companyId, ...identity, authorName: actor.portal ? user.fullName : 'پشتیبانی', visibility, body, kind: action, clientRequestId: dto.clientRequestId, statusHistoryId }, select: { ...safeMessageSelect, id: true } });
      const attachmentIds = [...new Set(dto.attachmentIds ?? [])];
      if (attachmentIds.length) {
        const attached = await tx.customerRequestMessageFile.updateMany({ where: { id: { in: attachmentIds }, requestId: id, organizationId: scope.organizationId, companyId: scope.companyId, authorId: identity.authorId, membershipId: identity.membershipId, principalType: identity.principalType, messageId: null, deletedAt: null, expiresAt: { gt: new Date() } }, data: { messageId: row.id } });
        if (attached.count !== attachmentIds.length) throw new ForbiddenException('پیوست معتبر و متعلق به این درخواست و فرستنده نیست');
      }
      const event: RequestEventKind = action === 'MESSAGE' ? actor.portal ? request.status === 'WAITING_FOR_CUSTOMER' ? 'CUSTOMER_RESPONSE' : 'MESSAGE' : 'RESPONSE' : action;
      if (visibility === 'CUSTOMER_VISIBLE') await this.events.record(tx, request, event, `message:${row.id}`, identity.authorId);
      await this.audit.record({ actorId: identity.authorId, organizationId: scope.organizationId, entityType: 'customer-request-message', entityId: row.id, action: 'customer_request.message_created', metadata: { requestId: id, companyId: scope.companyId, visibility, kind: action, attachmentCount: attachmentIds.length } }, tx);
      return { row: await tx.customerRequestMessage.findUniqueOrThrow({ where: { id: row.id }, select: safeMessageSelect }), event: visibility === 'CUSTOMER_VISIBLE' ? event : null };
    });
    if (result.event) await this.events.emit(id, result.event, `message:${result.row.id}`, identity.authorId);
    return this.present(result.row);
  }

  async markRead(id: string, position: string, p: PortalPrincipal) {
    const scope = await this.access(id, { portal: p });
    if (!/^\d{1,19}$/.test(position) || BigInt(position) > 9223372036854775807n) throw new BadRequestException('موقعیت خواندن نامعتبر است');
    const value = BigInt(position);
    if (value > 0n && !await this.prisma.customerRequestMessage.findFirst({ where: { requestId: id, organizationId: scope.organizationId, companyId: scope.companyId, position: value, ...portalMessagePredicate() }, select: { id: true } })) throw new NotFoundException('پیام عمومی یافت نشد');
    await this.prisma.$transaction(async tx => {
      await tx.customerRequestRead.upsert({ where: { requestId_membershipId: { requestId: id, membershipId: p.membershipId } }, create: { requestId: id, organizationId: scope.organizationId, companyId: scope.companyId, membershipId: p.membershipId, position: 0n }, update: {} });
      await tx.customerRequestRead.updateMany({ where: { requestId: id, membershipId: p.membershipId, position: { lt: value } }, data: { position: value } });
    });
    return { success: true };
  }

  async timeline(id: string, q: RequestCommunicationPageDto, actor: RequestActor) {
    const scope = await this.access(id, actor), internal = Boolean(actor.internal), page = q.page ?? 1, limit = q.limit ?? 20;
    if (scope.status === 'DRAFT') throw new ConflictException('تاریخچه ارتباطات پس از ارسال نهایی فعال می‌شود');
    const rows = await this.prisma.$queryRaw<Array<{ id: string; kind: string; body: string; createdAt: Date; authorName: string | null }>>`
      SELECT * FROM (
        SELECT 'message:' || m."id" AS id, m."kind" AS kind, m."body", m."createdAt", m."authorName" FROM "customer_request_messages" m
        WHERE m."requestId"=${id} AND m."organizationId"=${scope.organizationId} AND m."companyId"=${scope.companyId} AND (${internal} OR m."visibility"='CUSTOMER_VISIBLE')
        UNION ALL
        SELECT 'status:' || h."id", h."newStatus"::text, COALESCE(h."customerVisibleExplanation", 'وضعیت درخواست تغییر کرد'), h."createdAt", NULL::text FROM "customer_request_status_history" h
        WHERE h."requestId"=${id} AND h."organizationId"=${scope.organizationId} AND h."companyId"=${scope.companyId}
          AND NOT EXISTS (SELECT 1 FROM "customer_request_messages" m WHERE m."statusHistoryId"=h."id")
        UNION ALL
        SELECT 'operation:' || o."id", o."action", 'عملیات داخلی ثبت شد', o."createdAt", NULL::text FROM "customer_request_operational_history" o
        WHERE ${internal} AND o."requestId"=${id} AND o."organizationId"=${scope.organizationId} AND o."companyId"=${scope.companyId}
      ) events ORDER BY "createdAt" DESC, id DESC LIMIT ${limit + 1} OFFSET ${(page - 1) * limit}`;
    return { data: rows.slice(0, limit), meta: { page, limit, hasNext: rows.length > limit } };
  }

  async notifications(q: RequestCommunicationPageDto, p: PortalPrincipal, countOnly = false) {
    const page = q.page ?? 1, limit = q.limit ?? 20, where = this.notificationWhere(p);
    const unreadCount = await this.prisma.customerRequestNotification.count({ where: { ...where, readAt: null } });
    if (countOnly) return { unreadCount };
    const rows = await this.prisma.customerRequestNotification.findMany({ where, select: { id: true, requestId: true, kind: true, createdAt: true, readAt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * limit, take: limit + 1 });
    return { data: rows.slice(0, limit).map(row => ({ ...row, title: requestEventLabel[row.kind as RequestEventKind] || 'درخواست به‌روز شد' })), meta: { page, limit, hasNext: rows.length > limit }, unreadCount };
  }
  private notificationWhere(p: PortalPrincipal) { return { organizationId: p.organizationId, companyId: p.companyId, membershipId: p.membershipId, request: { organizationId: p.organizationId, companyId: p.companyId, ...(p.role !== 'CUSTOMER_ADMIN' && { OR: [{ creatorMembershipId: p.membershipId }, { shares: { some: { membershipId: p.membershipId, revokedAt: null } } }] }) } }; }
  async readNotification(id: string | null, p: PortalPrincipal) { await this.prisma.customerRequestNotification.updateMany({ where: { ...this.notificationWhere(p), ...(id ? { id } : {}), readAt: null }, data: { readAt: new Date() } }); return { success: true }; }
}
