import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ExecutionCase, Prisma } from '@prisma/client';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { parseNullableApiDate } from '../common/dates/api-date.util';
import { getCurrentOrganizationId } from '../common/tenant/tenant-scope.util';
import { PrismaService } from '../prisma/prisma.service';
import { TasksService } from '../tasks/tasks.service';
import { ExecutionAccessService } from './execution-access.service';
import { executionConflict, ExecutionPipelinesService, rejectNulls } from './execution-pipelines.service';
import {
  AssignExecutionCaseDto, CompleteExecutionChecklistDto, CreateExecutionCaseDto,
  CreateExecutionChecklistDto, ExecutionAssignmentOptionsDto, ExecutionCaseListDto,
  ExecutionCaseStatusDto, ExecutionListDto, ExecutionNoteDto, LinkExecutionTaskDto,
  TransitionExecutionCaseDto, UpdateExecutionCaseDto,
} from './dto/execution.dto';

// Deliberately do not include prices, financial documents, sales notes or
// arbitrary opportunity/task relations in technical execution responses.
const caseInclude = {
  pipeline: { select: { id: true, code: true, name: true, isActive: true } },
  stage: true,
  opportunity: { select: { id: true, title: true, company: { select: { id: true, legalName: true, brandName: true } } } },
  owner: { select: { id: true, fullName: true } },
  team: { select: { id: true, name: true } },
  checklist: { orderBy: [{ sortOrder: 'asc' as const }, { id: 'asc' as const }] },
} satisfies Prisma.ExecutionCaseInclude;

@Injectable()
export class ExecutionCasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ExecutionAccessService,
    private readonly pipelines: ExecutionPipelinesService,
    private readonly audit: AuditLogService,
    private readonly tasks: TasksService,
  ) {}

  async list(q: ExecutionCaseListDto, user: CurrentUserPayload) {
    const scope = await this.access.scope(user);
    const where: Prisma.ExecutionCaseWhereInput = { AND: [scope, {
      pipelineId: q.pipelineId, stageId: q.stageId, opportunityId: q.opportunityId,
      ownerId: q.ownerId, teamId: q.teamId, status: q.status,
      ...(q.companyId && { opportunity: { companyId: q.companyId } }),
      ...(q.search?.trim() && { title: { contains: q.search.trim(), mode: 'insensitive' } }),
    }] };
    const page = q.page ?? 1, limit = q.limit ?? 20;
    const [data, total] = await Promise.all([
      this.prisma.executionCase.findMany({ where, include: caseInclude, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }),
      this.prisma.executionCase.count({ where }),
    ]);
    return { data, meta: this.meta(total, page, limit) };
  }

  async get(id: string, user: CurrentUserPayload, db: Prisma.TransactionClient = this.prisma) {
    const row = await db.executionCase.findFirst({
      where: { AND: [{ id }, await this.access.scope(user, db)] }, include: caseInclude,
    });
    if (!row) throw new NotFoundException('پرونده اجرایی پیدا نشد');
    return row;
  }

  async opportunityOptions(q: ExecutionListDto, user: CurrentUserPayload) {
    this.access.require(user, 'execution-case:create', 'opportunity:view');
    const organizationId = getCurrentOrganizationId(user), page = q.page ?? 1, limit = q.limit ?? 20;
    const where: Prisma.OpportunityWhereInput = {
      organizationId, archivedAt: null, company: { organizationId, archivedAt: null },
      stage: { isTerminal: true, terminalType: 'WON' },
      ...(q.search?.trim() && { title: { contains: q.search.trim(), mode: 'insensitive' } }),
    };
    const [data, total] = await Promise.all([
      this.prisma.opportunity.findMany({ where, select: { id: true, title: true, company: { select: { id: true, legalName: true } } }, orderBy: [{ title: 'asc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }),
      this.prisma.opportunity.count({ where }),
    ]);
    return { data, meta: this.meta(total, page, limit) };
  }

  async teamOptions(q: ExecutionListDto, user: CurrentUserPayload) {
    this.access.require(user, 'execution-case:assign');
    const page = q.page ?? 1, limit = q.limit ?? 20;
    const where: Prisma.TeamWhereInput = {
      organizationId: getCurrentOrganizationId(user), isActive: true,
      ...(q.search?.trim() && { name: { contains: q.search.trim(), mode: 'insensitive' } }),
    };
    const [data, total] = await Promise.all([
      this.prisma.team.findMany({ where, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }),
      this.prisma.team.count({ where }),
    ]);
    return { data, meta: this.meta(total, page, limit) };
  }

  async ownerOptions(q: ExecutionAssignmentOptionsDto, user: CurrentUserPayload) {
    this.access.require(user, 'execution-case:assign');
    const organizationId = getCurrentOrganizationId(user), page = q.page ?? 1, limit = q.limit ?? 20;
    const where: Prisma.UserWhereInput = {
      isActive: true, principalType: 'INTERNAL',
      organizationMemberships: { some: { organizationId, status: 'ACTIVE', ...(q.teamId && { teamId: q.teamId }) } },
      ...(q.search?.trim() && { fullName: { contains: q.search.trim(), mode: 'insensitive' } }),
    };
    const [data, total] = await Promise.all([
      this.prisma.user.findMany({ where, select: { id: true, fullName: true }, orderBy: [{ fullName: 'asc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }),
      this.prisma.user.count({ where }),
    ]);
    return { data, meta: this.meta(total, page, limit) };
  }

  async create(dto: CreateExecutionCaseDto, user: CurrentUserPayload) {
    this.access.require(user, 'execution-case:view', 'execution-case:create', 'execution-pipeline:view', 'opportunity:view');
    const organizationId = getCurrentOrganizationId(user);
    return this.pipelines.transaction(async tx => {
      const opportunity = await tx.opportunity.findFirst({
        where: {
          id: dto.opportunityId, organizationId, archivedAt: null,
          company: { organizationId, archivedAt: null },
          stage: { isTerminal: true, terminalType: 'WON' },
        },
        select: { id: true },
      });
      if (!opportunity) throw new NotFoundException('فرصت فروش موفق و غیربایگانی‌شده پیدا نشد');
      const pipeline = await this.pipelines.get(dto.pipelineId, user, tx);
      if (!pipeline.isActive) throw new BadRequestException('پایپلاین غیرفعال است');
      this.pipelines.assertReady(pipeline.stages, pipeline.transitions);
      const initial = pipeline.stages.find(s => s.isActive && s.isInitial)!;
      const teamId = dto.teamId === undefined ? pipeline.defaultTeamId : dto.teamId;
      const ownerId = dto.ownerId === undefined ? (teamId ? null : user.userId) : dto.ownerId;
      if ((dto.teamId !== undefined && dto.teamId !== pipeline.defaultTeamId) || (ownerId && ownerId !== user.userId)) {
        this.access.require(user, 'execution-case:assign');
      }
      await this.validateAssignment(ownerId, teamId, organizationId, tx);
      const { opportunityId, pipelineId, plannedStartAt, dueAt, ...input } = dto;
      const dates = this.dates({ plannedStartAt, dueAt });
      const row = await tx.executionCase.create({ data: {
        ...input, organizationId, opportunityId, pipelineId, stageId: initial.id,
        title: dto.title.trim(), ownerId, teamId, createdById: user.userId, ...dates,
      } });
      await this.history(tx, row, user, 'created', undefined, { toStageId: initial.id, toStageName: initial.name, pipelineName: pipeline.name });
      await this.auditCase(tx, row, user, 'created', undefined, row);
      return this.get(row.id, user, tx);
    });
  }

  async update(id: string, dto: UpdateExecutionCaseDto, user: CurrentUserPayload) {
    rejectNulls(dto, ['title', 'priority']);
    return this.pipelines.transaction(async tx => {
      const before = await this.access.mutable(id, user, 'execution-case:update', tx);
      const { expectedRevision, plannedStartAt, dueAt, ...input } = dto;
      const dates = this.dates({ plannedStartAt, dueAt }, before);
      await this.change(tx, before, expectedRevision, { ...input, title: input.title?.trim(), ...dates });
      return this.finish(tx, before, user, 'updated');
    });
  }

  async assign(id: string, dto: AssignExecutionCaseDto, user: CurrentUserPayload) {
    if (dto.ownerId === undefined && dto.teamId === undefined) throw new BadRequestException('مسئول یا تیم را مشخص کنید');
    return this.pipelines.transaction(async tx => {
      const before = await this.access.mutable(id, user, 'execution-case:assign', tx);
      const ownerId = dto.ownerId === undefined ? before.ownerId : dto.ownerId;
      const teamId = dto.teamId === undefined ? before.teamId : dto.teamId;
      await this.validateAssignment(ownerId, teamId, before.organizationId, tx);
      await this.change(tx, before, dto.expectedRevision, { ownerId, teamId });
      return this.finish(tx, before, user, 'assigned');
    });
  }

  async transition(id: string, dto: TransitionExecutionCaseDto, user: CurrentUserPayload) {
    return this.pipelines.transaction(async tx => {
      const before = await this.access.mutable(id, user, 'execution-case:change-stage', tx);
      if (before.status !== 'ACTIVE') throw new BadRequestException('ابتدا پرونده متوقف‌شده را فعال کنید');
      const stage = await tx.executionStage.findFirst({
        where: { id: dto.toStageId, pipelineId: before.pipelineId, organizationId: before.organizationId, isActive: true },
      });
      const from = await tx.executionStage.findFirstOrThrow({ where: { id: before.stageId, organizationId: before.organizationId } });
      const edge = await tx.executionTransition.findFirst({ where: {
        organizationId: before.organizationId, pipelineId: before.pipelineId,
        fromStageId: before.stageId, toStageId: dto.toStageId, isActive: true,
      } });
      if (!stage || !edge || from.outcome) throw new BadRequestException('این جابه‌جایی در پایپلاین مجاز نیست');
      if (edge.requireNote && !dto.note?.trim()) throw new BadRequestException('توضیح تغییر مرحله الزامی است');
      if (stage.outcome) this.access.require(user, 'execution-case:close');
      if (stage.outcome === 'CANCELLED' && !dto.note?.trim()) throw new BadRequestException('دلیل لغو الزامی است');
      // Check on leaving a gated stage, entering a gated stage, and completion.
      if (from.requireChecklist || stage.requireChecklist || stage.outcome === 'COMPLETED') {
        const remaining = await tx.executionChecklistItem.count({ where: { organizationId: before.organizationId, caseId: id, isRequired: true, isCompleted: false } });
        if (remaining) throw new BadRequestException('چک‌لیست‌های الزامی هنوز تکمیل نشده‌اند');
      }
      if (stage.outcome === 'COMPLETED' && !dto.completionSummary?.trim()) throw new BadRequestException('گزارش تحویل نهایی الزامی است');
      const now = new Date();
      await this.change(tx, before, dto.expectedRevision, {
        stageId: stage.id, stageEnteredAt: now, status: stage.outcome ?? 'ACTIVE',
        completedAt: stage.outcome ? now : null,
        ...(stage.outcome === 'COMPLETED' && { completionSummary: dto.completionSummary!.trim() }),
      });
      return this.finish(tx, before, user, 'stage-changed', dto.note?.trim(), {
        fromStageId: from.id, fromStageName: from.name, toStageId: stage.id, toStageName: stage.name,
      });
    });
  }

  async status(id: string, dto: ExecutionCaseStatusDto, user: CurrentUserPayload) {
    // Completion/cancellation only happen through configured terminal stages.
    if (dto.status !== 'ACTIVE' && dto.status !== 'ON_HOLD') throw new BadRequestException('برای بستن پرونده به مرحله پایانی منتقل شوید');
    return this.pipelines.transaction(async tx => {
      const before = await this.access.mutable(id, user, 'execution-case:update', tx);
      if (before.status === dto.status) throw new BadRequestException('وضعیت تغییری نکرده است');
      if (dto.status === 'ON_HOLD' && !dto.reason?.trim()) throw new BadRequestException('دلیل توقف الزامی است');
      await this.change(tx, before, dto.expectedRevision, { status: dto.status, holdReason: dto.status === 'ON_HOLD' ? dto.reason!.trim() : null });
      return this.finish(tx, before, user, 'status-changed', dto.reason?.trim());
    });
  }

  async checklist(id: string, dto: CreateExecutionChecklistDto, user: CurrentUserPayload) {
    return this.pipelines.transaction(async tx => {
      const before = await this.access.mutable(id, user, 'execution-case:update', tx);
      await this.change(tx, before, dto.expectedRevision, {});
      const item = await tx.executionChecklistItem.create({ data: {
        organizationId: before.organizationId, caseId: id, title: dto.title.trim(),
        isRequired: dto.isRequired, sortOrder: dto.sortOrder,
      } });
      return this.finish(tx, before, user, 'checklist-added', undefined, { itemId: item.id, title: item.title });
    });
  }

  async completeChecklist(id: string, itemId: string, dto: CompleteExecutionChecklistDto, user: CurrentUserPayload) {
    return this.pipelines.transaction(async tx => {
      const before = await this.access.mutable(id, user, 'execution-case:update', tx);
      await this.change(tx, before, dto.expectedRevision, {});
      const result = await tx.executionChecklistItem.updateMany({
        where: { id: itemId, caseId: id, organizationId: before.organizationId },
        data: { isCompleted: dto.isCompleted, completedById: dto.isCompleted ? user.userId : null, completedAt: dto.isCompleted ? new Date() : null },
      });
      if (result.count !== 1) throw new NotFoundException('چک‌لیست پیدا نشد');
      return this.finish(tx, before, user, 'checklist-changed', undefined, { itemId, isCompleted: dto.isCompleted });
    });
  }

  async note(id: string, dto: ExecutionNoteDto, user: CurrentUserPayload) {
    return this.pipelines.transaction(async tx => {
      const before = await this.access.mutable(id, user, 'execution-case:update', tx);
      await this.change(tx, before, dto.expectedRevision, {});
      return this.finish(tx, before, user, 'note-added', dto.note.trim());
    });
  }

  async histories(id: string, q: ExecutionListDto, user: CurrentUserPayload) {
    await this.access.readable(id, user);
    const where = { caseId: id, organizationId: getCurrentOrganizationId(user) }, page = q.page ?? 1, limit = q.limit ?? 20;
    const [data, total] = await Promise.all([
      this.prisma.executionCaseHistory.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * limit, take: limit }),
      this.prisma.executionCaseHistory.count({ where }),
    ]);
    return { data, meta: this.meta(total, page, limit) };
  }

  async linkTask(id: string, dto: LinkExecutionTaskDto, user: CurrentUserPayload) {
    this.access.require(user, 'task:view');
    // A case link never grants task access. Validate through the existing task
    // policy before linking, and again for every read.
    const task = await this.tasks.assertReadable(dto.taskId, user);
    return this.pipelines.transaction(async tx => {
      const before = await this.access.mutable(id, user, 'execution-case:update', tx);
      if (task.organizationId !== before.organizationId || (task.opportunityId && task.opportunityId !== before.opportunityId)) {
        throw new BadRequestException('تسک متعلق به سازمان یا فرصت این پرونده نیست');
      }
      const source = await tx.executionCase.findFirstOrThrow({ where: { id, organizationId: before.organizationId }, select: { opportunity: { select: { companyId: true } } } });
      if (task.companyId && task.companyId !== source.opportunity.companyId) throw new BadRequestException('تسک متعلق به شرکت این پرونده نیست');
      await this.change(tx, before, dto.expectedRevision, {});
      await tx.executionTaskLink.create({ data: { organizationId: before.organizationId, caseId: id, taskId: dto.taskId, createdById: user.userId } });
      return this.finish(tx, before, user, 'task-linked', undefined, { taskId: task.id });
    });
  }

  async taskLinks(id: string, q: ExecutionListDto, user: CurrentUserPayload) {
    this.access.require(user, 'task:view');
    await this.access.readable(id, user);
    const page = q.page ?? 1, limit = q.limit ?? 20;
    const where = { caseId: id, organizationId: getCurrentOrganizationId(user) };
    const links = await this.prisma.executionTaskLink.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit });
    const data: Array<{ linkId: string; id: string; title: string; status: string }> = [];
    for (const link of links) {
      try {
        const task = await this.tasks.assertReadable(link.taskId, user);
        data.push({ linkId: link.id, id: task.id, title: task.title, status: task.status });
      } catch (error) {
        // Do not leak identifiers/titles of tasks outside the user's scope.
        if (!(error instanceof NotFoundException) && (error as { status?: number }).status !== 403) throw error;
      }
    }
    return { data, meta: { page, limit, hasNext: links.length === limit } };
  }

  private async validateAssignment(ownerId: string | null, teamId: string | null, organizationId: string, tx: Prisma.TransactionClient) {
    if (!ownerId && !teamId) throw new BadRequestException('حداقل یک مسئول یا تیم لازم است');
    await this.pipelines.assertTeam(teamId, organizationId, tx);
    if (ownerId && !await tx.organizationMembership.findFirst({
      where: { userId: ownerId, organizationId, status: 'ACTIVE', ...(teamId && { teamId }), user: { isActive: true, principalType: 'INTERNAL' } },
      select: { id: true },
    })) throw new BadRequestException('مسئول باید کاربر داخلی فعال همین سازمان و عضو تیم انتخاب‌شده باشد');
  }

  private dates(dto: { plannedStartAt?: string | null; dueAt?: string | null }, current?: ExecutionCase) {
    const plannedStartAt = dto.plannedStartAt === undefined ? current?.plannedStartAt : parseNullableApiDate(dto.plannedStartAt, 'plannedStartAt');
    const dueAt = dto.dueAt === undefined ? current?.dueAt : parseNullableApiDate(dto.dueAt, 'dueAt');
    if (plannedStartAt && dueAt && plannedStartAt > dueAt) throw new BadRequestException('موعد تحویل نباید قبل از شروع باشد');
    return { plannedStartAt, dueAt };
  }

  private async change(tx: Prisma.TransactionClient, before: ExecutionCase, revision: number, data: Prisma.ExecutionCaseUncheckedUpdateManyInput) {
    const changed = await tx.executionCase.updateMany({ where: { id: before.id, organizationId: before.organizationId, revision }, data: { ...data, revision: { increment: 1 } } });
    if (changed.count !== 1) executionConflict();
  }

  private async finish(tx: Prisma.TransactionClient, before: ExecutionCase, user: CurrentUserPayload, action: string, note?: string, metadata?: Prisma.InputJsonObject) {
    // The creator remains in scope even after handing the case to another team.
    // An assignee may hand it off and lose access, so return only the receipt
    // in that case, never re-read it outside their authorization scope.
    const after = await tx.executionCase.findFirstOrThrow({ where: { id: before.id, organizationId: before.organizationId } });
    await this.history(tx, after, user, action, note, metadata ?? {
      fromStatus: before.status, toStatus: after.status,
      fromOwnerId: before.ownerId, toOwnerId: after.ownerId, fromTeamId: before.teamId, toTeamId: after.teamId,
    });
    await this.auditCase(tx, after, user, action, before, after);
    const readable = await tx.executionCase.findFirst({ where: { AND: [{ id: before.id }, await this.access.scope(user, tx)] }, include: caseInclude });
    return readable ?? { id: after.id, revision: after.revision };
  }

  private history(tx: Prisma.TransactionClient, row: ExecutionCase, user: CurrentUserPayload, action: string, note?: string, metadata?: Prisma.InputJsonObject) {
    return tx.executionCaseHistory.create({ data: {
      organizationId: row.organizationId, caseId: row.id, actorId: user.userId, action, note, metadata,
    } });
  }

  private auditCase(tx: Prisma.TransactionClient, row: ExecutionCase, user: CurrentUserPayload, action: string, before?: unknown, after?: unknown) {
    return this.audit.record({ organizationId: row.organizationId, actorId: user.userId, entityType: 'execution-case', entityId: row.id, action: `execution-case.${action}`, before, after }, tx);
  }

  private meta(total: number, page: number, limit: number) {
    return { total, page, limit, totalPages: Math.ceil(total / limit), hasNext: page * limit < total, hasPrevious: page > 1 };
  }
}
