import 'reflect-metadata';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ExecutionCase, FileAttachmentEntityType } from '@prisma/client';
import { ExecutionAccessService } from '../src/execution/execution-access.service';
import { ExecutionPipelinesService } from '../src/execution/execution-pipelines.service';
import { ExecutionCasesService } from '../src/execution/execution-cases.service';
import { ExecutionCasesController, ExecutionPipelinesController } from '../src/execution/execution.controller';
import { EXECUTION_PERMISSIONS } from '../src/execution/execution-permissions';
import { AssignExecutionCaseDto, CreateExecutionCaseDto, CreateExecutionStageDto, RevisionDto } from '../src/execution/dto/execution.dto';
import { AttachmentsService } from '../src/attachments/attachments.service';
import { PERMISSIONS_KEY } from '../src/common/decorators/permissions.decorator';
import { CurrentUserPayload } from '../src/common/decorators/current-user.decorator';
import { tenantUser } from './helpers/tenant-user';

function actor(permissions: string[] = EXECUTION_PERMISSIONS.map(p => p.action)): CurrentUserPayload {
  const u = tenantUser<CurrentUserPayload>({ userId: 'actor', email: 'actor@example.test', role: 'REP', organizationId: 'org-a', teamId: 'untrusted-global-team' });
  return { ...u, tenantContext: { ...u.tenantContext!, permissions } };
}
const minimal = ['execution-case:view'];
const current = {
  id: 'case-a', organizationId: 'org-a', opportunityId: 'opp-a', pipelineId: 'pipe-a',
  stageId: 'start', ownerId: 'actor', teamId: null, createdById: 'actor',
  status: 'ACTIVE', revision: 3, plannedStartAt: null, dueAt: null,
} as ExecutionCase;
const start = { id: 'start', name: 'Start', isActive: true, isInitial: true, outcome: null, requireChecklist: false };
const done = { id: 'done', name: 'Done', isActive: true, isInitial: false, outcome: 'COMPLETED', requireChecklist: false };
const edge = { id: 'edge', fromStageId: 'start', toStageId: 'done', isActive: true, requireNote: false };

function harness() {
  let state = { ...current };
  const db: any = {
    organizationMembership: { findFirst: jest.fn().mockResolvedValue({ teamId: 'tenant-team' }) },
    executionCase: {
      findFirst: jest.fn().mockImplementation(async () => state),
      findFirstOrThrow: jest.fn().mockImplementation(async () => state),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockImplementation(async ({ data }) => ({ ...current, ...data, id: 'created-case' })),
      updateMany: jest.fn().mockImplementation(async ({ where, data }) => {
        if (where.revision !== state.revision) return { count: 0 };
        state = { ...state, ...data, revision: state.revision + 1 };
        return { count: 1 };
      }),
    },
    executionStage: {
      findFirst: jest.fn().mockResolvedValue(done),
      findFirstOrThrow: jest.fn().mockResolvedValue(start),
      create: jest.fn().mockResolvedValue({ id: 'new-stage' }),
      update: jest.fn(),
    },
    executionTransition: { findFirst: jest.fn().mockResolvedValue(edge) },
    executionChecklistItem: { count: jest.fn().mockResolvedValue(0), create: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    executionCaseHistory: { create: jest.fn(), count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
    opportunity: { findFirst: jest.fn().mockResolvedValue({ id: 'opp-a' }) },
    team: { findFirst: jest.fn().mockResolvedValue({ id: 'tenant-team' }) },
    executionPipeline: {
      findFirst: jest.fn().mockResolvedValue({ id: 'pipe-a', organizationId: 'org-a', name: 'Install', isActive: true, revision: 1, defaultTeamId: null, stages: [start, done], transitions: [edge] }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    executionTaskLink: { create: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
  };
  db.$transaction = jest.fn(async callback => callback(db));
  const audit: any = { record: jest.fn() };
  const tasks: any = { assertReadable: jest.fn().mockResolvedValue({ id: 'task-a', organizationId: 'org-a', opportunityId: 'opp-a', companyId: null, title: 'Task', status: 'TODO' }) };
  const access = new ExecutionAccessService(db);
  const pipelines = new ExecutionPipelinesService(db, access, audit);
  const cases = new ExecutionCasesService(db, access, pipelines, audit, tasks);
  return { db, access, pipelines, cases, audit, tasks };
}

describe('Execution authorization boundaries', () => {
  it('fails closed without trusted tenant context', async () => {
    const { access } = harness();
    await expect(access.scope({ userId: 'a', email: 'a', role: 'ADMIN' })).rejects.toThrow('TenantContext is required');
  });
  it('does not grant access merely for ADMIN or MANAGER base role', async () => {
    const { access } = harness();
    await expect(access.scope({ ...actor([]), role: 'ADMIN' })).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('requires base view permission even when organization scope is granted', async () => {
    const { access } = harness();
    await expect(access.scope(actor(['execution-case:view-organization']))).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('limits ordinary users to ownership or creation, always within their tenant', async () => {
    const { access, db } = harness();
    expect(await access.scope(actor(minimal))).toEqual({ organizationId: 'org-a', OR: [{ ownerId: 'actor' }, { createdById: 'actor' }] });
    expect(db.organizationMembership.findFirst).not.toHaveBeenCalled();
  });
  it('takes the team from the active tenant membership rather than User.teamId', async () => {
    const { access, db } = harness();
    expect(await access.scope(actor([...minimal, 'execution-case:view-team']))).toEqual({
      organizationId: 'org-a', OR: [{ ownerId: 'actor' }, { createdById: 'actor' }, { teamId: 'tenant-team' }],
    });
    expect(db.organizationMembership.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId: 'org-a', userId: 'actor', status: 'ACTIVE' }),
    }));
  });
  it('does not fall back to global team when membership has no team', async () => {
    const { access, db } = harness();
    db.organizationMembership.findFirst.mockResolvedValue(null);
    expect(await access.scope(actor([...minimal, 'execution-case:view-team']))).not.toHaveProperty('teamId');
    expect(JSON.stringify(await access.scope(actor([...minimal, 'execution-case:view-team'])))).not.toContain('untrusted-global-team');
  });
  it('organization view still cannot cross the organization boundary', async () => {
    const { access } = harness();
    expect(await access.scope(actor())).toEqual({ organizationId: 'org-a' });
  });
  it('returns 404 for an inaccessible case and keeps the scope in the query', async () => {
    const { access, db } = harness();
    db.executionCase.findFirst.mockResolvedValue(null);
    await expect(access.readable('other-tenant-case', actor(minimal))).rejects.toBeInstanceOf(NotFoundException);
    expect(db.executionCase.findFirst).toHaveBeenCalledWith({ where: { AND: [{ id: 'other-tenant-case' }, { organizationId: 'org-a', OR: [{ ownerId: 'actor' }, { createdById: 'actor' }] }] } });
  });
  it('view permission does not permit mutations', async () => {
    const { cases, db } = harness();
    await expect(cases.update('case-a', { expectedRevision: 3, title: 'Changed' }, actor(minimal))).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.executionCase.updateMany).not.toHaveBeenCalled();
  });
  it.each(['COMPLETED', 'CANCELLED'] as const)('rejects changes to %s cases', async status => {
    const { cases, db } = harness();
    db.executionCase.findFirst.mockResolvedValue({ ...current, status });
    await expect(cases.update('case-a', { expectedRevision: 3, title: 'Changed' }, actor())).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('validates attachment reads and writes with the same case policy', async () => {
    const { access } = harness();
    const service = Object.assign(Object.create(AttachmentsService.prototype), { executionAccess: access });
    const readable = jest.spyOn(access, 'readable'), mutable = jest.spyOn(access, 'mutable');
    await service.assertEntityAccess(FileAttachmentEntityType.EXECUTION_CASE, 'case-a', actor(minimal));
    expect(readable).toHaveBeenCalledWith('case-a', expect.anything());
    await expect(service.assertEntityAccess(FileAttachmentEntityType.EXECUTION_CASE, 'case-a', actor(minimal), true)).rejects.toBeInstanceOf(ForbiddenException);
    expect(mutable).toHaveBeenCalled();
  });
});

describe('Execution pipeline configuration', () => {
  it('accepts a connected graph with an initial and completion stage', () => {
    expect(() => harness().pipelines.assertReady([start, done], [edge])).not.toThrow();
  });
  it.each([
    [[done], []],
    [[start], []],
    [[start, { ...done, isInitial: true }], [edge]],
    [[start, done], []],
    [[start, done, { ...start, id: 'orphan', isInitial: false }], [edge]],
    [[start, { ...done, isActive: false }], [edge]],
    [[start, done], [edge, { ...edge, fromStageId: 'done', toStageId: 'start' }]],
  ])('rejects incomplete or unsafe pipeline graph %#', (stages, edges) => {
    expect(() => harness().pipelines.assertReady(stages as any, edges as any)).toThrow(BadRequestException);
  });
  it('rejects foreign-tenant pipeline identifiers', async () => {
    const { pipelines, db } = harness();
    db.executionPipeline.findFirst.mockResolvedValue(null);
    await expect(pipelines.get('foreign', actor())).rejects.toBeInstanceOf(NotFoundException);
    expect(db.executionPipeline.findFirst.mock.calls[0][0].where).toEqual({ id: 'foreign', organizationId: 'org-a' });
  });
  it('does not let runtime editors configure pipelines', async () => {
    const { pipelines, db } = harness();
    await expect(pipelines.update('pipe-a', { expectedRevision: 1, name: 'Changed' }, actor(['execution-pipeline:view', 'execution-case:update']))).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.executionPipeline.updateMany).not.toHaveBeenCalled();
  });
  it('maps concurrent serialization failure to a retryable 409', async () => {
    const { pipelines, db } = harness();
    db.$transaction.mockRejectedValue({ code: 'P2034' });
    await expect(pipelines.transaction(async () => null)).rejects.toBeInstanceOf(ConflictException);
  });
  it('requires a current pipeline revision', async () => {
    const { pipelines, db } = harness();
    db.executionPipeline.updateMany.mockResolvedValue({ count: 0 });
    await expect(pipelines.update('pipe-a', { expectedRevision: 99, name: 'Changed' }, actor())).rejects.toBeInstanceOf(ConflictException);
  });
  it('does not deactivate a stage containing open cases', async () => {
    const { pipelines, db } = harness();
    db.executionPipeline.findFirst.mockResolvedValue({ id: 'pipe-a', organizationId: 'org-a', isActive: false, stages: [{ ...start, isInitial: false }], transitions: [] });
    db.executionCase.count.mockResolvedValue(1);
    await expect(pipelines.updateStage('pipe-a', 'start', { expectedRevision: 1, isActive: false }, actor())).rejects.toBeInstanceOf(ConflictException);
  });
  it('does not change terminal semantics of a historically used stage', async () => {
    const { pipelines, db } = harness();
    db.executionCaseHistory.count.mockResolvedValue(1);
    await expect(pipelines.updateStage('pipe-a', 'done', { expectedRevision: 1, outcome: 'CANCELLED' }, actor())).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('Execution case lifecycle', () => {
  it('creates a separate case and never mutates the sales opportunity', async () => {
    const { cases, db } = harness();
    await cases.create({ opportunityId: 'opp-a', pipelineId: 'pipe-a', title: 'Installation' }, actor([...EXECUTION_PERMISSIONS.map(p => p.action), 'opportunity:view']));
    expect(db.executionCase.create.mock.calls[0][0].data).toMatchObject({
      organizationId: 'org-a', opportunityId: 'opp-a', pipelineId: 'pipe-a', stageId: 'start', ownerId: 'actor', createdById: 'actor',
    });
    expect(db.opportunity.findFirst.mock.calls[0][0].where).toMatchObject({ organizationId: 'org-a', archivedAt: null });
    expect(db.opportunity.findFirst.mock.calls[0][0].where.stage).toEqual({ isTerminal: true, terminalType: 'WON' });
  });
  it('requires sales visibility to create, but not to work on an assigned case', async () => {
    const { cases } = harness();
    await expect(cases.create({ opportunityId: 'opp-a', pipelineId: 'pipe-a', title: 'Install' }, actor())).rejects.toBeInstanceOf(ForbiddenException);
    await expect(cases.get('case-a', actor(minimal))).resolves.toBeDefined();
  });
  it('does not expose financial opportunity relations in case detail queries', async () => {
    const { cases, db } = harness();
    await cases.get('case-a', actor());
    expect(db.executionCase.findFirst.mock.calls[0][0].include.opportunity).toEqual({
      select: { id: true, title: true, company: { select: { id: true, legalName: true, brandName: true } } },
    });
  });
  it('rejects missing or archived source opportunities', async () => {
    const { cases, db } = harness();
    db.opportunity.findFirst.mockResolvedValue(null);
    await expect(cases.create({ opportunityId: 'foreign', pipelineId: 'pipe-a', title: 'Install' }, actor([...EXECUTION_PERMISSIONS.map(p => p.action), 'opportunity:view']))).rejects.toBeInstanceOf(NotFoundException);
    expect(db.executionCase.create).not.toHaveBeenCalled();
  });
  it('rejects inactive pipelines for new cases', async () => {
    const { cases, db } = harness();
    db.executionPipeline.findFirst.mockResolvedValue({ isActive: false });
    await expect(cases.create({ opportunityId: 'opp-a', pipelineId: 'pipe-a', title: 'Install' }, actor([...EXECUTION_PERMISSIONS.map(p => p.action), 'opportunity:view']))).rejects.toBeInstanceOf(BadRequestException);
  });
  it('does not allow assigning to a customer or inactive/foreign membership', async () => {
    const { cases, db } = harness();
    db.organizationMembership.findFirst.mockResolvedValue(null);
    await expect(cases.assign('case-a', { expectedRevision: 3, ownerId: 'customer' }, actor())).rejects.toBeInstanceOf(BadRequestException);
    expect(db.organizationMembership.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: 'customer', organizationId: 'org-a', status: 'ACTIVE', user: { isActive: true, principalType: 'INTERNAL' } }),
    }));
  });
  it('checks that the assigned owner belongs to the selected tenant team', async () => {
    const { cases, db } = harness();
    await cases.assign('case-a', { expectedRevision: 3, ownerId: 'owner', teamId: 'tenant-team' }, actor());
    expect(db.organizationMembership.findFirst.mock.calls[0][0].where).toMatchObject({ userId: 'owner', teamId: 'tenant-team', organizationId: 'org-a' });
  });
  it('rejects stale case revisions without history or audit writes', async () => {
    const { cases, db, audit } = harness();
    await expect(cases.update('case-a', { expectedRevision: 1, title: 'Changed' }, actor())).rejects.toBeInstanceOf(ConflictException);
    expect(db.executionCaseHistory.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
  it('rejects null titles that PartialType would otherwise allow', async () => {
    await expect(harness().cases.update('case-a', { expectedRevision: 3, title: null } as any, actor())).rejects.toBeInstanceOf(BadRequestException);
  });
  it('validates scheduling against both existing and updated dates', async () => {
    const { cases, db } = harness();
    db.executionCase.findFirst.mockResolvedValue({ ...current, plannedStartAt: new Date('2027-01-10') });
    await expect(cases.update('case-a', { expectedRevision: 3, dueAt: '2027-01-01' }, actor())).rejects.toBeInstanceOf(BadRequestException);
  });
  it('requires configured transitions and rejects skipping stages', async () => {
    const { cases, db } = harness();
    db.executionTransition.findFirst.mockResolvedValue(null);
    await expect(cases.transition('case-a', { expectedRevision: 3, toStageId: 'done', completionSummary: 'Delivered' }, actor())).rejects.toBeInstanceOf(BadRequestException);
    expect(db.executionCase.updateMany).not.toHaveBeenCalled();
  });
  it('requires close permission in addition to change-stage permission', async () => {
    const { cases } = harness();
    await expect(cases.transition('case-a', { expectedRevision: 3, toStageId: 'done', completionSummary: 'Delivered' }, actor([...minimal, 'execution-case:change-stage']))).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('prevents completion when required checklist items are unfinished', async () => {
    const { cases, db } = harness();
    db.executionChecklistItem.count.mockResolvedValue(1);
    await expect(cases.transition('case-a', { expectedRevision: 3, toStageId: 'done', completionSummary: 'Delivered' }, actor())).rejects.toBeInstanceOf(BadRequestException);
  });
  it('requires completion handover documentation', async () => {
    await expect(harness().cases.transition('case-a', { expectedRevision: 3, toStageId: 'done' }, actor())).rejects.toBeInstanceOf(BadRequestException);
  });
  it('completes atomically, recording immutable stage labels and audit in the same transaction', async () => {
    const { cases, db, audit } = harness();
    await cases.transition('case-a', { expectedRevision: 3, toStageId: 'done', completionSummary: 'Delivered' }, actor());
    expect(db.executionCase.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'COMPLETED', stageId: 'done', completionSummary: 'Delivered', completedAt: expect.any(Date), revision: { increment: 1 } });
    expect(db.executionCaseHistory.create.mock.calls[0][0].data).toMatchObject({ action: 'stage-changed', metadata: { fromStageId: 'start', fromStageName: 'Start', toStageId: 'done', toStageName: 'Done' } });
    expect(audit.record.mock.calls[0][1]).toBe(db);
  });
  it('requires a reason to cancel', async () => {
    const { cases, db } = harness();
    db.executionStage.findFirst.mockResolvedValue({ ...done, outcome: 'CANCELLED' });
    await expect(cases.transition('case-a', { expectedRevision: 3, toStageId: 'done' }, actor())).rejects.toBeInstanceOf(BadRequestException);
  });
  it('does not bypass terminal transitions through the status endpoint', async () => {
    await expect(harness().cases.status('case-a', { expectedRevision: 3, status: 'COMPLETED' }, actor())).rejects.toBeInstanceOf(BadRequestException);
  });
  it('requires a reason when putting work on hold', async () => {
    await expect(harness().cases.status('case-a', { expectedRevision: 3, status: 'ON_HOLD' }, actor())).rejects.toBeInstanceOf(BadRequestException);
  });
  it('blocks stage changes until an on-hold case is resumed', async () => {
    const { cases, db } = harness();
    db.executionCase.findFirst.mockResolvedValue({ ...current, status: 'ON_HOLD' });
    await expect(cases.transition('case-a', { expectedRevision: 3, toStageId: 'done' }, actor())).rejects.toBeInstanceOf(BadRequestException);
  });
  it('cannot attach a checklist item from another case', async () => {
    const { cases, db } = harness();
    db.executionChecklistItem.updateMany.mockResolvedValue({ count: 0 });
    await expect(cases.completeChecklist('case-a', 'foreign-item', { expectedRevision: 3, isCompleted: true }, actor())).rejects.toBeInstanceOf(NotFoundException);
    expect(db.executionChecklistItem.updateMany.mock.calls[0][0].where).toEqual({ id: 'foreign-item', caseId: 'case-a', organizationId: 'org-a' });
  });
  it('does not reveal linked tasks that the user cannot read', async () => {
    const { cases, db, tasks } = harness();
    db.executionTaskLink.findMany.mockResolvedValue([{ id: 'link-a', taskId: 'secret-task' }]);
    tasks.assertReadable.mockRejectedValue(new ForbiddenException());
    expect((await cases.taskLinks('case-a', { page: 1, limit: 20 }, actor([...minimal, 'task:view']))).data).toEqual([]);
  });
  it('rejects linking tasks from another organization', async () => {
    const { cases, db, tasks } = harness();
    tasks.assertReadable.mockResolvedValue({ organizationId: 'org-b', id: 'task-b' });
    await expect(cases.linkTask('case-a', { expectedRevision: 3, taskId: 'task-b' }, actor([...EXECUTION_PERMISSIONS.map(p => p.action), 'task:view']))).rejects.toBeInstanceOf(BadRequestException);
    expect(db.executionTaskLink.create).not.toHaveBeenCalled();
  });
});

describe('Execution API input and route policies', () => {
  it('requires positive explicit revisions', async () => {
    expect(await validate(plainToInstance(RevisionDto, {}))).not.toHaveLength(0);
    expect(await validate(plainToInstance(RevisionDto, { expectedRevision: 0 }))).not.toHaveLength(0);
    expect(await validate(plainToInstance(RevisionDto, { expectedRevision: 1 }))).toHaveLength(0);
  });
  it('permits explicit clearing of nullable assignment fields', async () => {
    expect(await validate(plainToInstance(AssignExecutionCaseDto, { expectedRevision: 1, ownerId: null }))).toHaveLength(0);
  });
  it('rejects whitespace-only case names and invalid dates', async () => {
    const dto = plainToInstance(CreateExecutionCaseDto, { opportunityId: '00000000-0000-4000-8000-000000000001', pipelineId: '00000000-0000-4000-8000-000000000002', title: '  ', dueAt: '2027-02-30' });
    const errors = await validate(dto);
    expect(errors.map(e => e.property)).toEqual(expect.arrayContaining(['title', 'dueAt']));
  });
  it('rejects null for non-nullable stage flags', async () => {
    const dto = plainToInstance(CreateExecutionStageDto, { expectedRevision: 1, code: 'START', name: 'Start', isInitial: null });
    expect((await validate(dto)).some(e => e.property === 'isInitial')).toBe(true);
  });
  it.each([ExecutionCasesController, ExecutionPipelinesController])('guards every handler on %p with explicit permissions', Controller => {
    for (const name of Object.getOwnPropertyNames(Controller.prototype).filter(n => n !== 'constructor')) {
      expect(Reflect.getMetadata(PERMISSIONS_KEY, Controller.prototype[name])).toBeDefined();
    }
  });
});
