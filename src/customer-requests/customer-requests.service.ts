import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { RequestCommunicationEventsService, RequestEventKind } from './request-communication-events.service';
import { CustomerRequestAvailabilityPolicy, CustomerRequestFormVersionStatus, CustomerRole, Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { getCurrentOrganizationId } from '../common/tenant/tenant-scope.util';
import { CompanyAccessService } from '../companies/company-access.service';
import type { PortalPrincipal } from '../customer-access/portal-principal';
import { PrismaService } from '../prisma/prisma.service';
import { destination, requestTransitions, customerMayCancel } from './customer-request-lifecycle';
import { parseCustomerRequestFormSchema, validateCustomerRequestAnswers } from './customer-request-form';
import type { ConfigureAvailabilityDto, CreatePortalRequestDto, CreateRequestTypeDto, PortalRequestListDto, RequestListDto, UpdateDraftDto, UpdateRequestStatusDto, UpdateRequestTypeDto } from './dto/customer-request.dto';

@Injectable()
export class CustomerRequestsService {
  constructor(private prisma: PrismaService, private audit: AuditLogService, private companyAccess: CompanyAccessService, @Optional() private events?: RequestCommunicationEventsService) {}
  listTypesInternal(user: CurrentUserPayload, includeRetired = false) {
    return this.prisma.customerRequestType.findMany({ where: { organizationId: getCurrentOrganizationId(user), ...(!includeRetired && { retiredAt: null }) }, include: { currentPublishedVersion: true, companyAvailability: { select: { companyId: true } }, _count: { select: { formVersions: true, requests: true } } }, orderBy: [{ displayOrder: 'asc' }, { displayName: 'asc' }] });
  }
  async createType(dto: CreateRequestTypeDto, user: CurrentUserPayload) {
    const organizationId = getCurrentOrganizationId(user), code = dto.code.trim().toUpperCase().replace(/[^A-Z0-9_]+/g, '_');
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(code)) throw new BadRequestException('Request type code is invalid');
    try { return await this.prisma.$transaction(async tx => { const row = await tx.customerRequestType.create({ data: { organizationId, code, displayName: dto.displayName.trim(), description: dto.description?.trim() || null, presentation: dto.presentation as Prisma.InputJsonValue | undefined, displayOrder: dto.displayOrder ?? 0, availabilityPolicy: dto.availabilityPolicy, defaultRoutingDestination: dto.defaultRoutingDestination, createdById: user.userId } }); await this.audit.record({ actorId: user.userId, organizationId, entityType: 'customer-request-type', entityId: row.id, action: 'customer_request_type.created', after: { code, displayName: row.displayName } }, tx); return row; }); } catch (error) { if (this.unique(error)) throw new ConflictException('Request type code already exists'); throw error; }
  }
  pipelines(user: CurrentUserPayload) {
    return this.prisma.executionPipeline.findMany({
      where: { organizationId: getCurrentOrganizationId(user), isActive: true },
      select: { id: true, name: true }, orderBy: { name: 'asc' },
    });
  }

  private async initialStage(db: Prisma.TransactionClient, organizationId: string, pipelineId?: string | null) {
    if (!pipelineId) throw new BadRequestException('ابتدا پایپلاین اجرایی را انتخاب کنید');
    const stage = await db.executionStage.findFirst({
      where: { organizationId, pipelineId, isInitial: true, isActive: true, outcome: null, pipeline: { isActive: true } },
      select: { id: true, name: true, pipelineId: true },
    });
    if (!stage) throw new BadRequestException('پایپلاین فعال با مرحله آغازین معتبر لازم است');
    return stage;
  }

  async updateType(id: string, dto: UpdateRequestTypeDto, user: CurrentUserPayload) {
    const organizationId = getCurrentOrganizationId(user), before = await this.typeOrThrow(id, organizationId);
    if (dto.executionPipelineId !== undefined) await this.initialStage(this.prisma, organizationId, dto.executionPipelineId);
    return this.prisma.$transaction(async tx => { const row = await tx.customerRequestType.update({ where: { id }, data: { executionPipelineId: dto.executionPipelineId, ...(dto.displayName !== undefined && { displayName: dto.displayName.trim() }), ...(dto.description !== undefined && { description: dto.description.trim() || null }), ...(dto.presentation !== undefined && { presentation: dto.presentation as Prisma.InputJsonValue }), ...(dto.displayOrder !== undefined && { displayOrder: dto.displayOrder }), ...(dto.isEnabled !== undefined && { isEnabled: dto.isEnabled }), ...(dto.availabilityPolicy !== undefined && { availabilityPolicy: dto.availabilityPolicy }), ...(dto.defaultRoutingDestination !== undefined && { defaultRoutingDestination: dto.defaultRoutingDestination }), ...(dto.retired !== undefined && { retiredAt: dto.retired ? new Date() : null, ...(dto.retired && { isEnabled: false }) }) } }); await this.audit.record({ actorId: user.userId, organizationId, entityType: 'customer-request-type', entityId: id, action: 'customer_request_type.updated', before: this.typeAudit(before), after: this.typeAudit(row) }, tx); return row; });
  }
  async configureAvailability(id: string, dto: ConfigureAvailabilityDto, user: CurrentUserPayload) {
    const organizationId = getCurrentOrganizationId(user); await this.typeOrThrow(id, organizationId); const companyIds = [...new Set(dto.companyIds)];
    if (companyIds.length && await this.prisma.company.count({ where: { id: { in: companyIds }, organizationId, archivedAt: null } }) !== companyIds.length) throw new BadRequestException('One or more companies are invalid');
    await this.prisma.$transaction(async tx => { await tx.customerRequestTypeCompanyAvailability.deleteMany({ where: { requestTypeId: id, organizationId } }); if (companyIds.length) await tx.customerRequestTypeCompanyAvailability.createMany({ data: companyIds.map(companyId => ({ requestTypeId: id, companyId, organizationId })) }); await tx.customerRequestType.update({ where: { id }, data: { availabilityPolicy: CustomerRequestAvailabilityPolicy.SELECTED_COMPANIES } }); await this.audit.record({ actorId: user.userId, organizationId, entityType: 'customer-request-type', entityId: id, action: 'customer_request_type.availability_changed', after: { companyIds } }, tx); }); return { requestTypeId: id, companyIds };
  }
  async saveDraftForm(typeId: string, input: unknown, user: CurrentUserPayload) {
    const organizationId = getCurrentOrganizationId(user); await this.typeOrThrow(typeId, organizationId); const schema = parseCustomerRequestFormSchema(input);
    return this.prisma.$transaction(async tx => { const draft = await tx.customerRequestFormVersion.findFirst({ where: { requestTypeId: typeId, status: 'DRAFT' }, orderBy: { version: 'desc' } }); const max = draft ? draft.version : ((await tx.customerRequestFormVersion.aggregate({ where: { requestTypeId: typeId }, _max: { version: true } }))._max.version ?? 0) + 1; const row = draft ? await tx.customerRequestFormVersion.update({ where: { id: draft.id }, data: { schema: schema as unknown as Prisma.InputJsonValue } }) : await tx.customerRequestFormVersion.create({ data: { requestTypeId: typeId, version: max, schema: schema as unknown as Prisma.InputJsonValue } }); await this.audit.record({ actorId: user.userId, organizationId, entityType: 'customer-request-form-version', entityId: row.id, action: 'customer_request_form.draft_saved', metadata: { requestTypeId: typeId, version: row.version, fieldCount: schema.fields.length } }, tx); return row; }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }
  async publishForm(typeId: string, user: CurrentUserPayload) {
    const organizationId = getCurrentOrganizationId(user); const type = await this.typeOrThrow(typeId, organizationId);
    await this.initialStage(this.prisma, organizationId, type.executionPipelineId);
    return this.prisma.$transaction(async tx => { const draft = await tx.customerRequestFormVersion.findFirst({ where: { requestTypeId: typeId, status: 'DRAFT' }, orderBy: { version: 'desc' } }); if (!draft) throw new ConflictException('No draft form version is available'); parseCustomerRequestFormSchema(draft.schema); const row = await tx.customerRequestFormVersion.update({ where: { id: draft.id }, data: { status: 'PUBLISHED', publishedAt: new Date(), publishedById: user.userId } }); await tx.customerRequestType.update({ where: { id: typeId }, data: { currentPublishedVersionId: row.id } }); await this.audit.record({ actorId: user.userId, organizationId, entityType: 'customer-request-form-version', entityId: row.id, action: 'customer_request_form.published', metadata: { requestTypeId: typeId, version: row.version } }, tx); return row; }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }
  async formHistory(typeId: string, user: CurrentUserPayload) { await this.typeOrThrow(typeId, getCurrentOrganizationId(user)); return this.prisma.customerRequestFormVersion.findMany({ where: { requestTypeId: typeId }, orderBy: { version: 'desc' } }); }
  portalCatalog(p: PortalPrincipal) { return this.prisma.customerRequestType.findMany({ where: this.availableTypeWhere(p), select: this.portalTypeSelect(), orderBy: [{ displayOrder: 'asc' }, { displayName: 'asc' }] }); }
  async portalType(id: string, p: PortalPrincipal) { const row = await this.prisma.customerRequestType.findFirst({ where: { id, ...this.availableTypeWhere(p) }, select: this.portalTypeSelect() }); if (!row) throw new NotFoundException('Request type not found'); return row; }
  async createPortalRequest(dto: CreatePortalRequestDto, p: PortalPrincipal) {
    const type = await this.portalType(dto.requestTypeId, p), version = type.currentPublishedVersion!, answers = validateCustomerRequestAnswers(version.schema, dto.answers ?? {}, true);
    if (parseCustomerRequestFormSchema(version.schema).fields.some(f => ['PDF', 'IMAGE'].includes(f.type) && answers[f.key])) {
      throw new BadRequestException('ابتدا پیش‌نویس را ذخیره کنید');
    }
    return this.prisma.$transaction(async tx => { const row = await tx.customerRequest.create({ data: { organizationId: p.organizationId, companyId: p.companyId, requestTypeId: type.id, formVersionId: version.id, creatorUserId: p.userId, creatorMembershipId: p.membershipId, title: dto.title.trim(), answers: answers as Prisma.InputJsonValue } }); await tx.customerRequestStatusHistory.create({ data: { organizationId: p.organizationId, companyId: p.companyId, requestId: row.id, newStatus: 'DRAFT', actorType: 'CUSTOMER', actorId: p.userId } }); await this.audit.record({ actorId: p.userId, actorMembershipId: p.membershipId, organizationId: p.organizationId, entityType: 'customer-request', entityId: row.id, action: 'customer_request.created', metadata: { companyId: p.companyId, requestTypeId: type.id, formVersionId: version.id } }, tx); return this.portalView(row.id, p, tx); });
  }
  async updateDraft(id: string, dto: UpdateDraftDto, p: PortalPrincipal) {
    const row = await this.portalMutation(id, p, true);
    if (row.status !== 'DRAFT') throw new ConflictException('فقط پیش‌نویس قابل ویرایش است');
    const answers = validateCustomerRequestAnswers(row.formVersion.schema, dto.answers, true);
    return this.prisma.$transaction(async tx => {
      const changed = await tx.customerRequest.updateMany({ where: { id, organizationId: p.organizationId, companyId: p.companyId, creatorMembershipId: p.membershipId, status: 'DRAFT', revision: dto.expectedRevision }, data: { ...(dto.title && { title: dto.title.trim() }), answers: answers as Prisma.InputJsonValue, revision: { increment: 1 } } });
      if (changed.count !== 1) throw new ConflictException('درخواست تغییر کرده است؛ پیش از ویرایش، اطلاعات را تازه‌سازی کنید');
      for (const field of parseCustomerRequestFormSchema(row.formVersion.schema).fields) {
        if (!['PDF', 'IMAGE'].includes(field.type)) continue;
        const scope = { requestId: id, organizationId: p.organizationId, companyId: p.companyId,
          membershipId: p.membershipId, authorId: p.userId, principalType: 'FORM:' + field.key, deletedAt: null };
        const fileId = answers[field.key];
        if (typeof fileId === 'string') {
          const saved = await tx.customerRequestMessageFile.updateMany({
            where: { ...scope, id: fileId, expiresAt: { gt: new Date() } },
            data: { expiresAt: new Date('9999-12-31T00:00:00Z') },
          });
          if (saved.count !== 1) throw new BadRequestException('فایل معتبر نیست یا منقضی شده است');
        }
        const previous = (row.answers as Record<string, unknown> | null)?.[field.key];
        if (typeof previous === 'string' && previous !== fileId) {
          await tx.customerRequestMessageFile.updateMany({ where: { ...scope, id: previous }, data: { deletedAt: new Date() } });
        }
      }
      return this.portalView(id, p, tx);
    });
  }
  async submit(id: string, p: PortalPrincipal) {
    const result = await this.prisma.$transaction(async tx => {
      const row = await tx.customerRequest.findFirst({ where: { id, organizationId: p.organizationId, companyId: p.companyId, creatorMembershipId: p.membershipId }, include: { formVersion: true, requestType: { include: { companyAvailability: true } } } });
      if (!row) throw new NotFoundException('Request not found');
      if (row.status !== 'DRAFT') throw new ConflictException('درخواست قبلاً ارسال شده یا تغییر کرده است');
      this.assertAvailable(row.requestType, p.companyId);
      validateCustomerRequestAnswers(row.formVersion.schema, row.answers);
      if (row.formVersion.status !== CustomerRequestFormVersionStatus.PUBLISHED) throw new ConflictException({ code: 'FORM_VERSION_UNAVAILABLE', message: 'نسخه فرم این پیش‌نویس دیگر قابل ارسال نیست؛ اطلاعات شما حفظ شده است.' });
      const stage = await this.initialStage(tx, p.organizationId, row.requestType.executionPipelineId);
      const trackingNumber = await this.tracking(tx), now = new Date();
      const changed = await tx.customerRequest.updateMany({ where: { id, organizationId: p.organizationId, companyId: p.companyId, creatorMembershipId: p.membershipId, status: 'DRAFT', revision: row.revision }, data: { executionPipelineId: stage.pipelineId, executionStageId: stage.id, status: 'SUBMITTED', trackingNumber, submittedAt: now, revision: { increment: 1 } } });
      if (changed.count !== 1) throw new ConflictException('درخواست هم‌زمان تغییر کرده است؛ اطلاعات را تازه‌سازی کنید');
      await tx.customerRequestStatusHistory.create({ data: { organizationId: p.organizationId, companyId: p.companyId, requestId: id, previousStatus: 'DRAFT', stageName: stage.name, newStatus: 'SUBMITTED', actorType: 'CUSTOMER', actorId: p.userId, customerVisibleExplanation: 'درخواست ثبت شد.' } });
      await this.audit.record({ actorId: p.userId, actorMembershipId: p.membershipId, organizationId: p.organizationId, entityType: 'customer-request', entityId: id, action: 'customer_request.submitted', metadata: { companyId: p.companyId, requestTypeId: row.requestTypeId, formVersionId: row.formVersionId, trackingNumber } }, tx);
      await this.events?.record(tx, row, 'SUBMITTED', `submitted:${id}`, p.userId);
      return this.portalView(id, p, tx);
    });
    await this.events?.emit(id, 'SUBMITTED', `submitted:${id}`, p.userId);
    return result;
  }
  async cancel(id: string, p: PortalPrincipal) {
    const row = await this.portalMutation(id, p, false);
    if (!customerMayCancel(row.status, row.creatorMembershipId === p.membershipId, p.role === CustomerRole.CUSTOMER_ADMIN)) throw new ConflictException('مشتری فقط پیش‌نویس یا درخواست ثبت‌شده را می‌تواند لغو کند');
    const result = await this.prisma.$transaction(async tx => {
      const changed = await tx.customerRequest.updateMany({ where: { id, organizationId: p.organizationId, companyId: p.companyId, status: row.status, revision: row.revision }, data: { status: 'CANCELLED', closedAt: new Date(), revision: { increment: 1 } } });
      if (!changed.count) throw new ConflictException('Request status changed; reload and try again');
      await tx.customerRequestStatusHistory.create({ data: { organizationId: p.organizationId, companyId: p.companyId, requestId: id, previousStatus: row.status, newStatus: 'CANCELLED', actorType: 'CUSTOMER', actorId: p.userId, customerVisibleExplanation: 'درخواست توسط مشتری لغو شد.' } });
      await this.audit.record({ actorId: p.userId, actorMembershipId: p.membershipId, organizationId: p.organizationId, entityType: 'customer-request', entityId: id, action: 'customer_request.cancelled', metadata: { companyId: p.companyId } }, tx);
      if (row.status !== 'DRAFT') await this.events?.record(tx, row, 'STATUS_CHANGED', `cancelled:${id}`, p.userId);
      return this.portalView(id, p, tx);
    });
    if (row.status !== 'DRAFT') await this.events?.emit(id, 'STATUS_CHANGED', `cancelled:${id}`, p.userId);
    return result;
  }
  async listPortal(q: PortalRequestListDto, p: PortalPrincipal) {
    const page = q.page ?? 1, limit = q.limit ?? 20;
    const access: Prisma.CustomerRequestWhereInput = p.role === CustomerRole.CUSTOMER_ADMIN ? {} : { OR: [{ creatorMembershipId: p.membershipId }, { shares: { some: { membershipId: p.membershipId, revokedAt: null } } }] };
    const where: Prisma.CustomerRequestWhereInput = { organizationId: p.organizationId, companyId: p.companyId, AND: [access, ...(q.search ? [{ OR: [{ trackingNumber: { contains: q.search, mode: 'insensitive' as const } }, { title: { contains: q.search, mode: 'insensitive' as const } }] }] : [])], ...(q.status && { status: q.status }), ...(q.requestTypeId && { requestTypeId: q.requestTypeId }) };
    if (q.unreadOnly) {
      const unread = await this.prisma.$queryRaw<Array<{ requestId: string }>>`SELECT DISTINCT m."requestId" FROM "customer_request_messages" m LEFT JOIN "customer_request_reads" r ON r."requestId"=m."requestId" AND r."membershipId"=${p.membershipId} WHERE m."organizationId"=${p.organizationId} AND m."companyId"=${p.companyId} AND m."visibility"='CUSTOMER_VISIBLE' AND m."principalType"='INTERNAL' AND m."position">COALESCE(r."position",0)`;
      where.id = { in: unread.map(row => row.requestId) };
    }
    const [data, total] = await Promise.all([this.prisma.customerRequest.findMany({ where, select: this.portalListSelect(), orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * limit, take: limit }), this.prisma.customerRequest.count({ where })]);
    const enriched = await Promise.all(data.map(async row => {
      const read = await this.prisma.customerRequestRead.findUnique({ where: { requestId_membershipId: { requestId: row.id, membershipId: p.membershipId } }, select: { position: true } });
      const [unreadMessageCount, latest] = await Promise.all([
        this.prisma.customerRequestMessage.count({ where: { requestId: row.id, organizationId: p.organizationId, companyId: p.companyId, visibility: 'CUSTOMER_VISIBLE', principalType: 'INTERNAL', position: { gt: read?.position ?? 0n } } }),
        this.prisma.customerRequestMessage.findFirst({ where: { requestId: row.id, organizationId: p.organizationId, companyId: p.companyId, visibility: 'CUSTOMER_VISIBLE' }, select: { createdAt: true }, orderBy: { position: 'desc' } }),
      ]);
      const lastStatus = await this.prisma.customerRequestStatusHistory.findFirst({ where: { requestId: row.id, organizationId: p.organizationId, companyId: p.companyId }, select: { createdAt: true }, orderBy: { createdAt: 'desc' } });
      const lastCustomerVisibleActivityAt = new Date(Math.max(latest?.createdAt.getTime() ?? 0, lastStatus?.createdAt.getTime() ?? 0, row.submittedAt?.getTime() ?? row.createdAt.getTime()));
      return { ...row, unreadMessageCount, lastCustomerVisibleActivityAt };
    }));
    return { data: enriched, meta: this.meta(total, page, limit) };
  }
  portalDetail(id: string, p: PortalPrincipal, db?: Prisma.TransactionClient) { return this.portalView(id, p, db); }
  async portalHistory(id: string, p: PortalPrincipal) { await this.portalView(id, p); return this.prisma.customerRequestStatusHistory.findMany({ where: { requestId: id, organizationId: p.organizationId, companyId: p.companyId }, select: { id: true, previousStatus: true, newStatus: true, stageName: true, customerVisibleExplanation: true, createdAt: true }, orderBy: { createdAt: 'asc' } }); }
  async listShares(id: string, p: PortalPrincipal) { await this.shareAdmin(id, p); return this.prisma.customerRequestShare.findMany({ where: { requestId: id, companyId: p.companyId, revokedAt: null }, select: { id: true, membershipId: true, createdAt: true, membership: { select: { role: true, user: { select: { id: true, fullName: true, email: true } } } } } }); }
  async share(id: string, membershipId: string, p: PortalPrincipal) { await this.shareAdmin(id, p); if (!await this.prisma.customerCompanyMembership.findFirst({ where: { id: membershipId, organizationId: p.organizationId, companyId: p.companyId, status: 'ACTIVE' } })) throw new BadRequestException('Eligible company member not found'); return this.prisma.$transaction(async tx => { const row = await tx.customerRequestShare.upsert({ where: { requestId_membershipId: { requestId: id, membershipId } }, create: { requestId: id, organizationId: p.organizationId, companyId: p.companyId, membershipId, sharedByUserId: p.userId }, update: { revokedAt: null, revokedByUserId: null, sharedByUserId: p.userId } }); await this.audit.record({ actorId: p.userId, actorMembershipId: p.membershipId, organizationId: p.organizationId, entityType: 'customer-request-share', entityId: row.id, action: 'customer_request.shared', metadata: { requestId: id, companyId: p.companyId, membershipId } }, tx); return row; }); }
  async revokeShare(id: string, shareId: string, p: PortalPrincipal) { await this.shareAdmin(id, p); return this.prisma.$transaction(async tx => { if (!(await tx.customerRequestShare.updateMany({ where: { id: shareId, requestId: id, organizationId: p.organizationId, companyId: p.companyId, revokedAt: null }, data: { revokedAt: new Date(), revokedByUserId: p.userId } })).count) throw new NotFoundException('Share not found'); await this.audit.record({ actorId: p.userId, actorMembershipId: p.membershipId, organizationId: p.organizationId, entityType: 'customer-request-share', entityId: shareId, action: 'customer_request.share_revoked', metadata: { requestId: id, companyId: p.companyId } }, tx); return { success: true }; }); }
  async listInternal(q: RequestListDto, user: CurrentUserPayload) { const organizationId = getCurrentOrganizationId(user), page = q.page ?? 1, limit = q.limit ?? 20; if (q.companyId) await this.companyAccess.assertCompanyReadable(q.companyId, user); const where: Prisma.CustomerRequestWhereInput = { organizationId, status: q.status ?? { not: 'DRAFT' }, ...(q.companyId && { companyId: q.companyId }), ...(q.requestTypeId && { requestTypeId: q.requestTypeId }), ...(q.search && { OR: [{ trackingNumber: { contains: q.search, mode: 'insensitive' } }, { title: { contains: q.search, mode: 'insensitive' } }] }), ...(q.submittedFrom || q.submittedTo ? { submittedAt: { ...(q.submittedFrom && { gte: new Date(q.submittedFrom) }), ...(q.submittedTo && { lte: new Date(q.submittedTo) }) } } : {}) }; const include = { executionStage: { select: { name: true } }, company: { select: { id: true, legalName: true, brandName: true } }, requestType: { select: { id: true, code: true, displayName: true } }, creator: { select: { id: true, fullName: true, email: true } } } as const; const [data, total] = await Promise.all([this.prisma.customerRequest.findMany({ where, include, orderBy: { submittedAt: 'desc' }, skip: (page - 1) * limit, take: limit }), this.prisma.customerRequest.count({ where })]); return { data, meta: this.meta(total, page, limit) }; }
  async internalDetail(id: string, user: CurrentUserPayload) { const row = await this.prisma.customerRequest.findFirst({ where: { id, organizationId: getCurrentOrganizationId(user), status: { not: 'DRAFT' } }, include: { executionStage: { select: { name: true } }, company: { select: { id: true, legalName: true, brandName: true } }, requestType: true, formVersion: true, creator: { select: { id: true, fullName: true, email: true } }, histories: { orderBy: { createdAt: 'asc' } } } }); if (!row) throw new NotFoundException('Customer request not found'); await this.companyAccess.assertCompanyReadable(row.companyId, user); return { ...row, allowedTransitions: await requestTransitions(this.prisma, row) }; }
  async changeStatus(id: string, dto: UpdateRequestStatusDto, user: CurrentUserPayload) {
    const row = await this.internalDetail(id, user);
    const organizationId = getCurrentOrganizationId(user);
    const result = await this.prisma.$transaction(async tx => {
      const stage = destination(await requestTransitions(tx, row), dto.toStageId, dto.internalReason || dto.customerVisibleExplanation);
      const status = stage.outcome === 'COMPLETED' ? 'CLOSED' : stage.outcome === 'CANCELLED' ? 'CANCELLED' : 'IN_PROGRESS';
      const event: RequestEventKind = status === 'CLOSED' ? 'CLOSED' : 'STATUS_CHANGED';
      const changed = await tx.customerRequest.updateMany({ where: { id, organizationId, companyId: row.companyId, status: row.status, revision: dto.expectedRevision ?? row.revision }, data: { executionStageId: stage.id, status, revision: { increment: 1 }, closedAt: ['CLOSED', 'CANCELLED'].includes(status) ? new Date() : null } });
      if (changed.count !== 1) throw new ConflictException('Customer request status changed concurrently');
      const updated = await tx.customerRequest.findUniqueOrThrow({ where: { id } });
      await tx.customerRequestStatusHistory.create({ data: { organizationId, companyId: row.companyId, requestId: id, previousStatus: row.status, newStatus: status, stageName: stage.name, actorType: 'INTERNAL', actorId: user.userId, customerVisibleExplanation: dto.customerVisibleExplanation?.trim() || null, internalReason: dto.internalReason?.trim() || null } });
      await this.audit.record({ actorId: user.userId, organizationId, entityType: 'customer-request', entityId: id, action: 'customer_request.status_changed', before: { status: row.status, stageId: row.executionStageId }, after: { status, stageId: stage.id }, metadata: { companyId: row.companyId } }, tx);
      await this.events?.record(tx, updated, event, `status:${id}:${updated.revision}`, user.userId);
      return { updated, event };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    await this.events?.emit(id, result.event, `status:${id}:${result.updated.revision}`, user.userId);
    return result.updated;
  }
  private availableTypeWhere(p: PortalPrincipal): Prisma.CustomerRequestTypeWhereInput { return { organizationId: p.organizationId, isEnabled: true, retiredAt: null, currentPublishedVersionId: { not: null }, executionPipeline: { isActive: true }, OR: [{ availabilityPolicy: 'ALL_PORTAL_COMPANIES' }, { availabilityPolicy: 'SELECTED_COMPANIES', companyAvailability: { some: { companyId: p.companyId } } }] }; }
  private portalTypeSelect(): Prisma.CustomerRequestTypeSelect { return { id: true, code: true, displayName: true, description: true, presentation: true, displayOrder: true, currentPublishedVersion: { select: { id: true, version: true, schema: true } } }; }
  private async portalMutation(id: string, p: PortalPrincipal, ownOnly: boolean) { const row = await this.prisma.customerRequest.findFirst({ where: { id, organizationId: p.organizationId, companyId: p.companyId, ...(ownOnly && { creatorMembershipId: p.membershipId }) }, include: { formVersion: true } }); if (!row || (row.creatorMembershipId !== p.membershipId && p.role !== CustomerRole.CUSTOMER_ADMIN)) throw new NotFoundException('Customer request not found'); return row; }
  private async portalView(id: string, p: PortalPrincipal, db: Prisma.TransactionClient = this.prisma) {
    const row = await db.customerRequest.findFirst({ where: { id, organizationId: p.organizationId, companyId: p.companyId, ...(p.role !== CustomerRole.CUSTOMER_ADMIN && { OR: [{ creatorMembershipId: p.membershipId }, { shares: { some: { membershipId: p.membershipId, revokedAt: null } } }] }) }, select: { id: true, revision: true, trackingNumber: true, title: true, status: true, executionStage: { select: { name: true } }, answers: true, submittedAt: true, createdAt: true, updatedAt: true, creatorMembershipId: true, requestType: { select: { id: true, code: true, displayName: true } }, formVersion: { select: { id: true, version: true, schema: true } }, histories: { select: { id: true, previousStatus: true, newStatus: true, stageName: true, customerVisibleExplanation: true, createdAt: true }, orderBy: { createdAt: 'asc' } } } });
    if (!row) throw new NotFoundException('Customer request not found');
    return { ...row, allowedActions: { edit: row.status === 'DRAFT' && row.creatorMembershipId === p.membershipId, submit: row.status === 'DRAFT' && row.creatorMembershipId === p.membershipId, cancel: customerMayCancel(row.status, row.creatorMembershipId === p.membershipId, p.role === CustomerRole.CUSTOMER_ADMIN), share: p.role === CustomerRole.CUSTOMER_ADMIN && row.status !== 'DRAFT' } };
  }
  private async shareAdmin(id: string, p: PortalPrincipal) { if (p.role !== CustomerRole.CUSTOMER_ADMIN) throw new ForbiddenException('Only customer admins may manage sharing'); if (!await this.prisma.customerRequest.findFirst({ where: { id, organizationId: p.organizationId, companyId: p.companyId, status: { not: 'DRAFT' } } })) throw new NotFoundException('Customer request not found'); }
  private async typeOrThrow(id: string, organizationId: string) { const row = await this.prisma.customerRequestType.findFirst({ where: { id, organizationId } }); if (!row) throw new NotFoundException('Request type not found'); return row; }
  private assertAvailable(type: any, companyId: string) { if (!type.isEnabled || type.retiredAt || !type.currentPublishedVersionId || (type.availabilityPolicy === CustomerRequestAvailabilityPolicy.SELECTED_COMPANIES && !type.companyAvailability.some((x: any) => x.companyId === companyId))) throw new ConflictException({ code: 'REQUEST_TYPE_UNAVAILABLE', message: 'این نوع درخواست دیگر برای شرکت فعال قابل ارسال نیست؛ پیش‌نویس شما حفظ شده است.' }); }
  private async tracking(tx: Prisma.TransactionClient) { for (let i = 0; i < 8; i++) { const value = `NSH-${new Date().getUTCFullYear()}-${randomBytes(5).toString('hex').toUpperCase()}`; if (!await tx.customerRequest.findUnique({ where: { trackingNumber: value } })) return value; } throw new ConflictException('Could not allocate tracking number'); }
  private portalListSelect(): Prisma.CustomerRequestSelect { return { id: true, trackingNumber: true, title: true, status: true, executionStage: { select: { name: true } }, submittedAt: true, createdAt: true, updatedAt: true, creatorMembershipId: true, requestType: { select: { id: true, code: true, displayName: true } } }; }
  private typeAudit(row: any) { return { executionPipelineId: row.executionPipelineId, displayName: row.displayName, description: row.description, displayOrder: row.displayOrder, availabilityPolicy: row.availabilityPolicy, isEnabled: row.isEnabled, retiredAt: row.retiredAt }; }
  private unique(error: unknown) { return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'; }
  private meta(total: number, page: number, limit: number) { const totalPages = Math.ceil(total / limit); return { total, page, limit, totalPages, hasNext: page < totalPages, hasPrevious: page > 1 }; }
}
