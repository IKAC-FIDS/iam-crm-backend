import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { getCurrentOrganizationId, tenantScope } from '../common/tenant/tenant-scope.util';
import { CompaniesService } from '../companies/companies.service';
import { CompanyRegistryLookupService } from '../companies/company-registry-lookup.service';
import { duplicateCompanyNationalId, normalizeCompanyNationalId } from '../companies/company-national-id.util';
import { PrismaService } from '../prisma/prisma.service';
import { ConvertLeadBankDto, LeadBankAssignmentOptionsDto, LeadBankListDto, SaveLeadBankDto, UpdateLeadBankDto } from './lead-bank.dto';
import { LEAD_COMPANY_IMPORT_PREFIX, linkedLeadCompanyId, normalizeLeadDuplicateName, normalizeLeadName, registryCompanyInput } from './lead-bank.util';

@Injectable()
export class LeadBankService {
  constructor(private prisma: PrismaService, private audit: AuditLogService,
    private companies: CompaniesService, private registry: CompanyRegistryLookupService) {}

  async fromCompany(id: string, user: CurrentUserPayload) {
    const organizationId = getCurrentOrganizationId(user);
    const importKey = LEAD_COMPANY_IMPORT_PREFIX + id;
    try {
      return await this.prisma.$transaction(async tx => {
        const company = await tx.company.findFirst({
          where: { id, organizationId, archivedAt: null },
          select: { legalName: true, nationalId: true, industryId: true, engagementStatus: true },
        });
        if (!company) throw new NotFoundException('شرکت پیدا نشد');
        if (company.engagementStatus !== 'NEEDS_ACTION') throw new BadRequestException('شرکت باید نیازمند اقدام باشد');
        if (!company.industryId) throw new BadRequestException('ابتدا صنعت شرکت را مشخص کنید');
        const normalizedName = normalizeLeadName(company.legalName);
        const existing = await tx.leadBankEntry.findFirst({ where: { organizationId, OR: [
          { importKey }, { companyId: id }, { normalizedName },
          ...(company.nationalId ? [{ nationalId: company.nationalId }] : []),
        ] } });
        if (existing) throw new ConflictException('این شرکت یا نام مشابه آن قبلاً در بانک سرنخ‌ها ثبت شده است');
        const entry = await tx.leadBankEntry.create({ data: {
          organizationId, importKey, normalizedName, legalName: company.legalName,
          industryId: company.industryId, nationalId: company.nationalId, createdById: user.userId,
        } });
        await this.audit.record({ actorId: user.userId, organizationId, entityType: 'lead-bank',
          entityId: entry.id, action: 'lead_bank.from_company', metadata: { companyId: id }, after: entry }, tx);
        return { id: entry.id, sourceCompanyId: id };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) { this.rethrow(error); }
  }

  async list(q: LeadBankListDto, user: CurrentUserPayload) {
    const organizationId = getCurrentOrganizationId(user), page = q.page ?? 1, limit = q.limit ?? 20;
    const where: Prisma.LeadBankEntryWhereInput = {
      organizationId, status: q.status ?? 'READY', ...(q.industryId && { industryId: q.industryId }),
      ...(q.search?.trim() && { OR: [
        { normalizedName: { contains: normalizeLeadName(q.search) } },
        { nationalId: { contains: q.search.trim() } },
      ] }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.leadBankEntry.findMany({ where, include: { industry: { select: { id: true, name: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }),
      this.prisma.leadBankEntry.count({ where }),
    ]);
    return { data: data.map(entry => ({ ...entry, sourceCompanyId: linkedLeadCompanyId(entry.importKey) })), meta: { total, page, limit, totalPages: Math.ceil(total / limit), hasNext: page * limit < total, hasPrevious: page > 1 } };
  }

  industries() { return this.prisma.industry.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }); }

  owners(user: CurrentUserPayload) {
    return this.prisma.user.findMany({ where: { ...tenantScope.activeMembership(user), isActive: true, principalType: 'INTERNAL' }, select: { id: true, fullName: true }, orderBy: [{ fullName: 'asc' }, { id: 'asc' }] });
  }

  async assignmentTeams(q: LeadBankAssignmentOptionsDto, user: CurrentUserPayload) {
    const page = q.page ?? 1, limit = q.limit ?? 20;
    const where: Prisma.TeamWhereInput = { organizationId: getCurrentOrganizationId(user), isActive: true, ...(q.search?.trim() && { name: { contains: q.search.trim(), mode: 'insensitive' } }) };
    const [rows, total] = await Promise.all([this.prisma.team.findMany({ where, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }), this.prisma.team.count({ where })]);
    return { data: rows.map(row => ({ id: row.id, label: row.name })), meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  async assignmentOwners(q: LeadBankAssignmentOptionsDto, user: CurrentUserPayload) {
    const organizationId = getCurrentOrganizationId(user), page = q.page ?? 1, limit = q.limit ?? 20;
    if (q.teamId && !await this.prisma.team.findFirst({ where: { id: q.teamId, organizationId, isActive: true }, select: { id: true } })) throw new BadRequestException('تیم فعال همین سازمان را انتخاب کنید');
    const where: Prisma.UserWhereInput = { isActive: true, principalType: 'INTERNAL', organizationMemberships: { some: { organizationId, status: 'ACTIVE', ...(q.teamId && { teamId: q.teamId }) } }, ...(q.search?.trim() && { fullName: { contains: q.search.trim(), mode: 'insensitive' } }) };
    const [rows, total] = await Promise.all([this.prisma.user.findMany({ where, select: { id: true, fullName: true }, orderBy: [{ fullName: 'asc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }), this.prisma.user.count({ where })]);
    return { data: rows.map(row => ({ id: row.id, label: row.fullName })), meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  private async entry(id: string, user: CurrentUserPayload) {
    const row = await this.prisma.leadBankEntry.findFirst({ where: { id, organizationId: getCurrentOrganizationId(user) } });
    if (!row) throw new NotFoundException('سرنخ پیدا نشد');
    return row;
  }

  private async validate(dto: { industryId: string; nationalId?: string | null; legalName: string }, org: string, sourceCompanyId?: string | null) {
    if (!await this.prisma.industry.findUnique({ where: { id: dto.industryId }, select: { id: true } })) throw new BadRequestException('صنعت معتبر را از فهرست انتخاب کنید');
    if (dto.nationalId && await this.prisma.company.findFirst({ where: { organizationId: org, nationalId: dto.nationalId, ...(sourceCompanyId && { id: { not: sourceCompanyId } }) }, select: { id: true } })) duplicateCompanyNationalId();
  }

  private conflict(): never { throw new ConflictException('سرنخ تغییر کرده یا قبلاً منتقل شده است؛ فهرست را تازه‌سازی کنید'); }
  private rethrow(error: unknown): never {
    if ((error as { code?: string })?.code === 'P2002') throw new ConflictException('سرنخی با این شناسه ملی قبلاً در بانک ثبت شده است');
    if ((error as { code?: string })?.code === 'P2034') throw new ConflictException('ثبت هم‌زمان اطلاعات رخ داده است؛ دوباره تلاش کنید تا تکراری‌بودن سرنخ بررسی شود');
    throw error;
  }

  async create(dto: SaveLeadBankDto, user: CurrentUserPayload) {
    const organizationId = getCurrentOrganizationId(user);
    const nationalId = normalizeCompanyNationalId(dto.nationalId);
    const legalName = dto.legalName?.trim();
    const nameKey = legalName && normalizeLeadDuplicateName(legalName);
    if (!nameKey) throw new BadRequestException('نام معتبر شرکت الزامی است');
    await this.validate({ ...dto, nationalId }, organizationId);
    try { return await this.prisma.$transaction(async tx => {
      // Include READY/CONVERTED bank entries and active/archived companies.
      // SERIALIZABLE prevents two simultaneous API registrations from both
      // passing the name predicate. Legacy duplicate names remain untouched.
      const [duplicates] = await tx.$queryRaw<{ nameExists: boolean; nationalIdExists: boolean }[]>`
        WITH candidates AS (
          SELECT "legalName", "nationalId" FROM companies WHERE "organizationId" = ${organizationId}
          UNION ALL
          SELECT "legalName", "nationalId" FROM lead_bank_entries WHERE "organizationId" = ${organizationId}
        )
        SELECT EXISTS (
          SELECT 1 FROM candidates WHERE regexp_replace(
            regexp_replace(lower(translate(normalize("legalName", NFKC),
              'يك۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', 'یک01234567890123456789')), '[^[:alnum:]]', '', 'g'),
            '^شرکت', '') = ${nameKey}
        ) AS "nameExists", EXISTS (
          SELECT 1 FROM candidates WHERE btrim(translate("nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')) = ${nationalId}
        ) AS "nationalIdExists"
      `;
      if (duplicates.nationalIdExists) throw new ConflictException({ code: 'LEAD_BANK_NATIONAL_ID_EXISTS', field: 'nationalId', message: 'این شناسه ملی قبلاً در بانک سرنخ‌ها یا شرکت‌های سازمان ثبت شده است' });
      if (duplicates.nameExists) throw new ConflictException({ code: 'LEAD_BANK_NAME_EXISTS', field: 'legalName', message: 'این نام قبلاً در بانک سرنخ‌ها یا شرکت‌های سازمان ثبت شده است' });
      const row = await tx.leadBankEntry.create({ data: { organizationId, legalName, normalizedName: normalizeLeadName(legalName), nationalId, industryId: dto.industryId, createdById: user.userId } });
      await this.audit.record({ actorId: user.userId, organizationId, entityType: 'lead-bank', entityId: row.id, action: 'lead_bank.created', after: row }, tx);
      return row;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }); } catch (error) { this.rethrow(error); }
  }

  async update(id: string, dto: UpdateLeadBankDto, user: CurrentUserPayload) {
    const before = await this.entry(id, user);
    await this.validate(dto, before.organizationId, linkedLeadCompanyId(before.importKey));
    try { return await this.prisma.$transaction(async tx => {
      const changed = await tx.leadBankEntry.updateMany({ where: { id, organizationId: before.organizationId, status: 'READY', revision: dto.expectedRevision }, data: { legalName: dto.legalName, normalizedName: normalizeLeadName(dto.legalName), nationalId: dto.nationalId || null, industryId: dto.industryId, revision: { increment: 1 } } });
      if (changed.count !== 1) this.conflict();
      const after = await tx.leadBankEntry.findUniqueOrThrow({ where: { id } });
      await this.audit.record({ actorId: user.userId, organizationId: before.organizationId, entityType: 'lead-bank', entityId: id, action: 'lead_bank.updated', before, after }, tx);
      return after;
    }); } catch (error) { this.rethrow(error); }
  }

  async remove(id: string, expectedRevision: number, user: CurrentUserPayload) {
    const before = await this.entry(id, user);
    return this.prisma.$transaction(async tx => {
      const removed = await tx.leadBankEntry.deleteMany({ where: { id, organizationId: before.organizationId, status: 'READY', revision: expectedRevision } });
      if (removed.count !== 1) this.conflict();
      await this.audit.record({ actorId: user.userId, organizationId: before.organizationId, entityType: 'lead-bank', entityId: id, action: 'lead_bank.deleted', before }, tx);
      return { deleted: true };
    });
  }

  async lookup(id: string, nationalId: string, user: CurrentUserPayload) {
    const row = await this.entry(id, user);
    if (row.status !== 'READY') this.conflict();
    return this.registry.lookup(nationalId, row.organizationId);
  }

  async convert(id: string, dto: ConvertLeadBankDto, user: CurrentUserPayload) {
    const row = await this.entry(id, user);
    const sourceCompanyId = linkedLeadCompanyId(row.importKey);
    // Safe replay after post-commit network/import/audit failure. Never create twice.
    if (row.status === 'CONVERTED') {
      if (row.nationalId !== dto.nationalId) this.conflict();
      return { companyId: row.companyId, alreadyConverted: true };
    }
    if (row.revision !== dto.expectedRevision) this.conflict();
    const assignmentScope = dto.assignmentScope ?? 'ORGANIZATION';
    if (assignmentScope === 'SELF' && (dto.ownerId !== user.userId || dto.teamId)) throw new BadRequestException('در واگذاری به خودم، مسئول باید خود شما و تیم خالی باشد');
    if (assignmentScope === 'TEAM' && !dto.teamId) throw new BadRequestException('برای واگذاری تیمی، انتخاب تیم الزامی است');
    if (assignmentScope !== 'TEAM' && dto.teamId) throw new BadRequestException('تیم فقط در دامنه واگذاری تیمی قابل انتخاب است');
    await this.validate({ legalName: row.legalName, nationalId: dto.nationalId, industryId: dto.industryId }, row.organizationId, sourceCompanyId);
    const result = await this.registry.lookup(dto.nationalId, row.organizationId);
    const input = registryCompanyInput(result, dto.nationalId, dto.ownerId, dto.industryId);
    const nameChanged = normalizeLeadName(row.legalName) !== normalizeLeadName(input.legalName);
    if ((nameChanged && dto.acceptedRegistryLegalName !== input.legalName)
      || (dto.acceptedRegistryLegalName !== undefined && dto.acceptedRegistryLegalName !== input.legalName)) {
      throw new ConflictException({ code: 'LEAD_BANK_REGISTRY_NAME_CONFIRMATION_REQUIRED', message: 'نام ثبتی با نام سرنخ متفاوت است یا نتیجه استعلام تغییر کرده؛ دوباره استعلام و جایگزینی نام را تأیید کنید.' });
    }
    const claim = async (tx: Prisma.TransactionClient) => {
      const claimed = await tx.leadBankEntry.updateMany({
        where: { id, organizationId: row.organizationId, status: 'READY', revision: dto.expectedRevision },
        data: { revision: { increment: 1 } },
      });
      if (claimed.count !== 1) this.conflict();
      if (assignmentScope === 'TEAM' && !await tx.team.findFirst({ where: { id: dto.teamId, organizationId: row.organizationId, isActive: true }, select: { id: true } })) throw new BadRequestException('تیم فعال همین سازمان را انتخاب کنید');
      if (!await tx.user.findFirst({ where: { id: dto.ownerId, organizationMemberships: { some: { organizationId: row.organizationId, status: 'ACTIVE', ...(assignmentScope === 'TEAM' && { teamId: dto.teamId }) } }, isActive: true, principalType: 'INTERNAL' }, select: { id: true } })) throw new BadRequestException('مسئول باید کاربر داخلی فعال همین سازمان و در حالت تیمی عضو تیم انتخابی باشد');
    };

    const finish = async (tx: Prisma.TransactionClient, companyId: string) => {
      await tx.leadBankEntry.update({
        where: { id },
        data: { status: 'CONVERTED', legalName: input.legalName, normalizedName: normalizeLeadName(input.legalName), nationalId: dto.nationalId, industryId: dto.industryId, companyId, convertedAt: new Date(), convertedById: user.userId },
      });
      await this.audit.record({
        actorId: user.userId, organizationId: row.organizationId, entityType: 'lead-bank', entityId: id,
        action: 'lead_bank.converted', before: row,
        after: { companyId, ownerId: dto.ownerId, nationalId: dto.nationalId, industryId: dto.industryId, registryLegalName: input.legalName },
        metadata: { assignmentScope, teamId: dto.teamId, registryNameReplacementConfirmed: nameChanged, previousLegalName: row.legalName, acceptedRegistryLegalName: dto.acceptedRegistryLegalName },
      }, tx);
    };

    if (sourceCompanyId) {
      try {
        return await this.prisma.$transaction(async tx => {
          await claim(tx);
          await this.applyLinkedCompanyConversion(tx, sourceCompanyId, row.organizationId, input, dto, user);
          await finish(tx, sourceCompanyId);
          return { companyId: sourceCompanyId, alreadyConverted: false };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      } catch (error) {
        this.rethrow(error);
      }
    }

    const company = await this.companies.create(input, user, { before: claim, after: finish });
    return { companyId: company.id, alreadyConverted: false };
  }

  private async applyLinkedCompanyConversion(
    tx: Prisma.TransactionClient,
    companyId: string,
    organizationId: string,
    input: { legalName: string },
    dto: ConvertLeadBankDto,
    user: CurrentUserPayload,
  ) {
    const where = { id: companyId, organizationId, archivedAt: null };
    const company = await tx.company.findFirst({
      where,
      select: { legalName: true, nationalId: true, industryId: true, industry: true, ownerId: true },
    });
    if (!company) throw new NotFoundException('شرکت اصلی پیدا نشد یا بایگانی شده است');
    if (company.nationalId && normalizeCompanyNationalId(company.nationalId) !== dto.nationalId) {
      throw new ConflictException('شناسه ملی استعلام‌شده باید با شناسه شرکت اصلی یکسان باشد');
    }

    const permissions = user.tenantContext?.permissions ?? [];
    const ownerChanged = company.ownerId !== dto.ownerId;
    if (ownerChanged && (user.role === UserRole.BOARDS || !permissions.includes('company:change-owner'))) {
      throw new ForbiddenException('برای واگذاری شرکت ثبت‌شده، مجوز تغییر مالک شرکت لازم است');
    }
    const identityChanged = company.legalName !== input.legalName
      || company.nationalId !== dto.nationalId || company.industryId !== dto.industryId;
    if (identityChanged && !permissions.includes('company:update')) {
      throw new ForbiddenException('برای ذخیره تغییرات اطلاعات شرکت ثبت‌شده، مجوز ویرایش شرکت لازم است');
    }

    if (!ownerChanged && !identityChanged) return;

    const data: Prisma.CompanyUncheckedUpdateManyInput = {};
    if (ownerChanged) data.ownerId = dto.ownerId;
    if (identityChanged) {
      data.legalName = input.legalName;
      data.nationalId = dto.nationalId;
      data.industryId = dto.industryId;
      if (company.industryId !== dto.industryId) {
        const industry = await tx.industry.findUnique({ where: { id: dto.industryId }, select: { name: true } });
        if (!industry) throw new BadRequestException('صنعت معتبر را از فهرست انتخاب کنید');
        data.industry = industry.name;
      }
    }
    const updated = await tx.company.updateMany({ where, data });
    if (updated.count !== 1) this.conflict();
    await this.audit.record({
      actorId: user.userId, organizationId, entityType: 'company', entityId: companyId,
      action: 'company.updated_from_lead_bank', before: company, after: data,
    }, tx);
  }
}
