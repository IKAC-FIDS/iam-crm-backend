import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { getCurrentOrganizationId } from '../common/tenant/tenant-scope.util';
import { PrismaService } from '../prisma/prisma.service';
import { ExecutionAccessService } from './execution-access.service';
import {
  CreateExecutionPipelineDto, CreateExecutionStageDto, ExecutionListDto,
  SaveExecutionTransitionDto, UpdateExecutionPipelineDto, UpdateExecutionStageDto,
} from './dto/execution.dto';

const pipelineInclude = {
  defaultTeam: { select: { id: true, name: true, isActive: true } },
  stages: { orderBy: [{ sortOrder: 'asc' as const }, { id: 'asc' as const }] },
  transitions: { orderBy: { id: 'asc' as const } },
} satisfies Prisma.ExecutionPipelineInclude;

export function executionConflict(): never {
  throw new ConflictException('اطلاعات تغییر کرده است؛ دوباره دریافت کنید و با نسخه جدید تلاش کنید');
}

export function rejectNulls(dto: object, fields: string[]) {
  for (const field of fields) {
    if ((dto as Record<string, unknown>)[field] === null) throw new BadRequestException(`${field} cannot be null`);
  }
}

@Injectable()
export class ExecutionPipelinesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ExecutionAccessService,
    private readonly audit: AuditLogService,
  ) {}

  // Serializable transactions make configuration edits and runtime validation
  // observe a consistent graph; callers retry a 409, never a partial mutation.
  async transaction<T>(callback: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(callback, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === 'P2034') executionConflict();
      if (code === 'P2002') throw new ConflictException('کد یا ارتباط تکراری است');
      throw error;
    }
  }

  async list(q: ExecutionListDto, user: CurrentUserPayload) {
    this.access.require(user, 'execution-pipeline:view');
    const where: Prisma.ExecutionPipelineWhereInput = {
      organizationId: getCurrentOrganizationId(user),
      ...(!this.access.has(user, 'execution-pipeline:manage') && { isActive: true }),
      ...(q.search?.trim() && { OR: [
        { name: { contains: q.search.trim(), mode: 'insensitive' } },
        { code: { contains: q.search.trim(), mode: 'insensitive' } },
      ] }),
    };
    const page = q.page ?? 1, limit = q.limit ?? 20;
    const [data, total] = await Promise.all([
      this.prisma.executionPipeline.findMany({ where, include: pipelineInclude, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }),
      this.prisma.executionPipeline.count({ where }),
    ]);
    return { data, meta: { total, page, limit, totalPages: Math.ceil(total / limit), hasNext: page * limit < total, hasPrevious: page > 1 } };
  }

  async get(id: string, user: CurrentUserPayload, db: Prisma.TransactionClient = this.prisma) {
    this.access.require(user, 'execution-pipeline:view');
    const row = await db.executionPipeline.findFirst({
      where: { id, organizationId: getCurrentOrganizationId(user) }, include: pipelineInclude,
    });
    if (!row) throw new NotFoundException('پایپلاین اجرایی پیدا نشد');
    return row;
  }

  async assertTeam(teamId: string | null | undefined, organizationId: string, tx: Prisma.TransactionClient) {
    if (teamId && !await tx.team.findFirst({ where: { id: teamId, organizationId, isActive: true }, select: { id: true } })) {
      throw new BadRequestException('تیم فعال همین سازمان را انتخاب کنید');
    }
  }

  async create(dto: CreateExecutionPipelineDto, user: CurrentUserPayload) {
    this.access.require(user, 'execution-pipeline:manage', 'execution-pipeline:view');
    const organizationId = getCurrentOrganizationId(user);
    return this.transaction(async tx => {
      await this.assertTeam(dto.defaultTeamId, organizationId, tx);
      const row = await tx.executionPipeline.create({ data: {
        organizationId, code: dto.code.toUpperCase(), name: dto.name.trim(),
        description: dto.description?.trim(), defaultTeamId: dto.defaultTeamId,
        // A new pipeline is a draft until its graph is configured and activated.
        isActive: false,
      }, include: pipelineInclude });
      await this.log(tx, row.id, 'created', user, undefined, row);
      return row;
    });
  }

  async update(id: string, dto: UpdateExecutionPipelineDto, user: CurrentUserPayload) {
    this.access.require(user, 'execution-pipeline:manage');
    rejectNulls(dto, ['name', 'isActive']);
    return this.transaction(async tx => {
      const before = await this.get(id, user, tx);
      await this.assertTeam(dto.defaultTeamId, before.organizationId, tx);
      if (dto.isActive === true) this.assertReady(before.stages, before.transitions);
      const { expectedRevision, ...input } = dto;
      await this.bump(tx, id, before.organizationId, expectedRevision, {
        ...input, name: input.name?.trim(), description: input.description === null ? null : input.description?.trim(),
      });
      const after = await this.get(id, user, tx);
      await this.log(tx, id, 'updated', user, before, after);
      return after;
    });
  }

  async createStage(id: string, dto: CreateExecutionStageDto, user: CurrentUserPayload) {
    this.access.require(user, 'execution-pipeline:manage');
    return this.transaction(async tx => {
      const pipeline = await this.get(id, user, tx);
      if (dto.isInitial && dto.outcome) throw new BadRequestException('مرحله آغازین نمی‌تواند پایانی باشد');
      if (dto.isInitial && pipeline.stages.some(s => s.isInitial)) throw new ConflictException('ابتدا مرحله آغازین قبلی را تغییر دهید');
      const { expectedRevision, ...input } = dto;
      const row = await tx.executionStage.create({ data: {
        ...input, organizationId: pipeline.organizationId, pipelineId: id,
        code: dto.code.toUpperCase(), name: dto.name.trim(),
      } });
      // Adding a disconnected stage to a published pipeline requires first
      // disabling it; existing cases can continue while configuration is draft.
      if (pipeline.isActive) throw new BadRequestException('برای افزودن مرحله ابتدا پایپلاین را غیرفعال کنید');
      await this.bump(tx, id, pipeline.organizationId, expectedRevision);
      await this.log(tx, id, 'stage-created', user, undefined, row);
      return { stage: row, revision: expectedRevision + 1 };
    });
  }

  async updateStage(id: string, stageId: string, dto: UpdateExecutionStageDto, user: CurrentUserPayload) {
    this.access.require(user, 'execution-pipeline:manage');
    rejectNulls(dto, ['name', 'isInitial', 'isActive', 'sortOrder', 'requireChecklist']);
    return this.transaction(async tx => {
      const pipeline = await this.get(id, user, tx);
      const before = pipeline.stages.find(s => s.id === stageId);
      if (!before) throw new NotFoundException('مرحله پیدا نشد');
      const { expectedRevision, ...input } = dto;
      const next = { ...before, ...input };
      if (next.isInitial && (!next.isActive || next.outcome)) throw new BadRequestException('مرحله آغازین باید فعال و غیرپایانی باشد');
      if (next.isInitial && pipeline.stages.some(s => s.id !== stageId && s.isInitial)) throw new ConflictException('پایپلاین فقط یک مرحله آغازین دارد');
      const used = await tx.executionCase.count({ where: { organizationId: pipeline.organizationId, stageId } });
      const requestUse = await tx.customerRequest.count({
        where: { organizationId: pipeline.organizationId, executionStageId: stageId, status: { in: ['SUBMITTED', 'IN_PROGRESS'] } },
      });
      if (requestUse && (!next.isActive || next.outcome !== before.outcome)) {
        throw new ConflictException('درخواست باز در این مرحله وجود دارد');
      }
      const historicalUse = await tx.executionCaseHistory.count({ where: {
        organizationId: pipeline.organizationId, case: { pipelineId: id },
        OR: [{ metadata: { path: ['fromStageId'], equals: stageId } }, { metadata: { path: ['toStageId'], equals: stageId } }],
      } });
      if ((used || historicalUse) && dto.outcome !== undefined && dto.outcome !== before.outcome) {
        throw new ConflictException('ماهیت پایانی مرحله استفاده‌شده قابل تغییر نیست');
      }
      if (!next.isActive && await tx.executionCase.count({ where: {
        organizationId: pipeline.organizationId, stageId, status: { in: ['ACTIVE', 'ON_HOLD'] },
      } })) throw new ConflictException('پرونده باز در این مرحله وجود دارد');
      const stages = pipeline.stages.map(s => s.id === stageId ? next : s);
      if (pipeline.isActive) this.assertReady(stages, pipeline.transitions);
      await tx.executionStage.update({ where: { id: stageId }, data: { ...input, name: input.name?.trim() } });
      await this.bump(tx, id, pipeline.organizationId, expectedRevision);
      await this.log(tx, id, 'stage-updated', user, before, next);
      return { stage: await tx.executionStage.findUniqueOrThrow({ where: { id: stageId } }), revision: expectedRevision + 1 };
    });
  }

  async saveTransition(id: string, dto: SaveExecutionTransitionDto, user: CurrentUserPayload) {
    this.access.require(user, 'execution-pipeline:manage');
    return this.transaction(async tx => {
      const pipeline = await this.get(id, user, tx);
      const from = pipeline.stages.find(s => s.id === dto.fromStageId);
      const to = pipeline.stages.find(s => s.id === dto.toStageId);
      if (!from || !to || from.id === to.id) throw new BadRequestException('مبدأ و مقصد باید دو مرحله متفاوت همین پایپلاین باشند');
      if (dto.isActive !== false && (!from.isActive || !to.isActive || from.outcome)) throw new BadRequestException('انتقال از مرحله پایانی یا بین مراحل غیرفعال مجاز نیست');
      const before = pipeline.transitions.find(t => t.fromStageId === from.id && t.toStageId === to.id);
      const row = await tx.executionTransition.upsert({
        where: { pipelineId_fromStageId_toStageId: { pipelineId: id, fromStageId: from.id, toStageId: to.id } },
        create: { organizationId: pipeline.organizationId, pipelineId: id, fromStageId: from.id, toStageId: to.id, isActive: dto.isActive, requireNote: dto.requireNote },
        update: { isActive: dto.isActive, requireNote: dto.requireNote },
      });
      const transitions = [...pipeline.transitions.filter(t => t.id !== row.id), row];
      if (pipeline.isActive) this.assertReady(pipeline.stages, transitions);
      await this.bump(tx, id, pipeline.organizationId, dto.expectedRevision);
      await this.log(tx, id, 'transition-saved', user, before, row);
      return { transition: row, revision: dto.expectedRevision + 1 };
    });
  }

  assertReady(
    stages: Array<{ id: string; isActive: boolean; isInitial: boolean; outcome: string | null }>,
    transitions: Array<{ fromStageId: string; toStageId: string; isActive: boolean }>,
  ) {
    const active = stages.filter(s => s.isActive), initial = active.filter(s => s.isInitial);
    if (initial.length !== 1 || initial[0].outcome || !active.some(s => s.outcome === 'COMPLETED')) {
      throw new BadRequestException('یک مرحله آغازین و حداقل یک مرحله تکمیل فعال لازم است');
    }
    const edges = transitions.filter(t => t.isActive);
    for (const edge of edges) {
      const from = active.find(s => s.id === edge.fromStageId);
      if (!from || from.outcome || !active.some(s => s.id === edge.toStageId)) {
        throw new BadRequestException('مسیر فعال نباید به مرحله غیرفعال متصل باشد یا از مرحله پایانی خارج شود');
      }
    }
    const walk = (seeds: string[], reverse = false) => {
      const seen = new Set(seeds);
      for (let changed = true; changed;) {
        changed = false;
        for (const edge of edges) {
          const from = reverse ? edge.toStageId : edge.fromStageId, to = reverse ? edge.fromStageId : edge.toStageId;
          if (seen.has(from) && !seen.has(to)) { seen.add(to); changed = true; }
        }
      }
      return seen;
    };
    const reachable = walk([initial[0].id]);
    const closable = walk(active.filter(s => s.outcome).map(s => s.id), true);
    if (active.some(s => !reachable.has(s.id) || !closable.has(s.id))) {
      throw new BadRequestException('همه مراحل فعال باید از آغاز قابل دسترسی باشند و مسیر رسیدن به پایان داشته باشند');
    }
  }

  private async bump(tx: Prisma.TransactionClient, id: string, organizationId: string, revision: number, data: Prisma.ExecutionPipelineUncheckedUpdateManyInput = {}) {
    const changed = await tx.executionPipeline.updateMany({ where: { id, organizationId, revision }, data: { ...data, revision: { increment: 1 } } });
    if (changed.count !== 1) executionConflict();
  }

  private log(tx: Prisma.TransactionClient, entityId: string, action: string, user: CurrentUserPayload, before?: unknown, after?: unknown) {
    return this.audit.record({ organizationId: getCurrentOrganizationId(user), actorId: user.userId, entityType: 'execution-pipeline', entityId, action: `execution-pipeline.${action}`, before, after }, tx);
  }
}
