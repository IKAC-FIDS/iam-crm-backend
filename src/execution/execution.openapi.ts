import { ExecutionCaseStatus, ExecutionStageOutcome, Priority } from '@prisma/client';

type Schema = Record<string, any>;
const uuid = { type: 'string', format: 'uuid' };
const text = { type: 'string' };
const nullableText = { ...text, nullable: true };
const nullableUuid = { ...uuid, nullable: true };
const integer = { type: 'integer' };
const flag = { type: 'boolean' };
const date = { type: 'string', format: 'date-time' };
const nullableDate = { ...date, nullable: true };
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const nullableRef = (name: string) => ({ type: 'object', allOf: [ref(name)], nullable: true });
const array = (name: string) => ({ type: 'array', items: ref(name) });
const object = (properties: Schema, required = Object.keys(properties)) => ({ type: 'object', required, properties });
const enumeration = (values: object) => ({ type: 'string', enum: Object.values(values) });

export const EXECUTION_RESPONSE_SCHEMAS: Record<string, Schema> = {
  ExecutionNamedTeam: object({ id: uuid, name: text }),
  ExecutionNamedUser: object({ id: uuid, fullName: text }),
  ExecutionCompanySummary: object({ id: uuid, legalName: text, brandName: nullableText }),
  ExecutionOpportunitySummary: object({ id: uuid, title: text, company: ref('ExecutionCompanySummary') }),
  ExecutionStageResponse: object({
    id: uuid, organizationId: uuid, pipelineId: uuid, code: text, name: text,
    description: nullableText, color: nullableText, sortOrder: integer,
    isInitial: flag, isActive: flag, outcome: { ...enumeration(ExecutionStageOutcome), nullable: true },
    maxDurationDays: { ...integer, nullable: true }, requireChecklist: flag,
    createdAt: date, updatedAt: date,
  }),
  ExecutionTransitionResponse: object({
    id: uuid, organizationId: uuid, pipelineId: uuid, fromStageId: uuid, toStageId: uuid,
    isActive: flag, requireNote: flag,
  }),
  ExecutionPipelineSummary: object({ id: uuid, code: text, name: text, isActive: flag }),
  ExecutionPipelineResponse: object({
    id: uuid, organizationId: uuid, code: text, name: text, description: nullableText,
    isActive: flag, defaultTeamId: nullableUuid, defaultTeam: nullableRef('ExecutionNamedTeam'),
    revision: integer, createdAt: date, updatedAt: date,
    stages: array('ExecutionStageResponse'), transitions: array('ExecutionTransitionResponse'),
  }),
  ExecutionChecklistResponse: object({
    id: uuid, organizationId: uuid, caseId: uuid, title: text, isRequired: flag,
    isCompleted: flag, completedById: nullableUuid, completedAt: nullableDate, sortOrder: integer,
  }),
  ExecutionCaseResponse: object({
    id: uuid, organizationId: uuid, opportunityId: uuid, pipelineId: uuid, stageId: uuid,
    title: text, description: nullableText, scopeOfWork: nullableText, location: nullableText,
    customerContact: nullableText, priority: enumeration(Priority), status: enumeration(ExecutionCaseStatus),
    holdReason: nullableText, completionSummary: nullableText,
    ownerId: nullableUuid, teamId: nullableUuid, plannedStartAt: nullableDate, dueAt: nullableDate,
    completedAt: nullableDate, stageEnteredAt: date, createdById: uuid, revision: integer,
    createdAt: date, updatedAt: date,
    pipeline: ref('ExecutionPipelineSummary'), stage: ref('ExecutionStageResponse'),
    opportunity: ref('ExecutionOpportunitySummary'), owner: nullableRef('ExecutionNamedUser'),
    team: nullableRef('ExecutionNamedTeam'), checklist: array('ExecutionChecklistResponse'),
  }),
  ExecutionMutationReceipt: object({ id: uuid, revision: integer }),
  ExecutionMutationResponse: {
    description: 'Full case while still readable; only id/revision after an assignment that removes the actor from scope.',
    anyOf: [ref('ExecutionCaseResponse'), ref('ExecutionMutationReceipt')],
  },
  ExecutionHistoryResponse: object({
    id: uuid, organizationId: uuid, caseId: uuid, actorId: uuid, action: text,
    note: nullableText, metadata: { type: 'object', nullable: true, additionalProperties: true }, createdAt: date,
  }),
  ExecutionLinkedTaskSummary: object({ id: uuid, linkId: uuid, title: text, status: text }),
};

const caseMutation = { schema: ref('ExecutionMutationResponse') };
export const EXECUTION_SUCCESS_PAYLOADS: Record<string, { schema: Schema; paginated?: boolean; metaSchema?: Schema }> = {
  'GET /api/execution/pipelines': { schema: ref('ExecutionPipelineResponse'), paginated: true },
  'GET /api/execution/pipelines/{id}': { schema: ref('ExecutionPipelineResponse') },
  'POST /api/execution/pipelines': { schema: ref('ExecutionPipelineResponse') },
  'PATCH /api/execution/pipelines/{id}': { schema: ref('ExecutionPipelineResponse') },
  'POST /api/execution/pipelines/{id}/stages': { schema: object({ stage: ref('ExecutionStageResponse'), revision: integer }) },
  'PATCH /api/execution/pipelines/{id}/stages/{stageId}': { schema: object({ stage: ref('ExecutionStageResponse'), revision: integer }) },
  'PUT /api/execution/pipelines/{id}/transitions': { schema: object({ transition: ref('ExecutionTransitionResponse'), revision: integer }) },
  'GET /api/execution/cases': { schema: ref('ExecutionCaseResponse'), paginated: true },
  'POST /api/execution/cases': { schema: ref('ExecutionCaseResponse') },
  'GET /api/execution/cases/{id}': { schema: ref('ExecutionCaseResponse') },
  'PATCH /api/execution/cases/{id}': caseMutation,
  'POST /api/execution/cases/{id}/assign': caseMutation,
  'POST /api/execution/cases/{id}/transition': caseMutation,
  'POST /api/execution/cases/{id}/status': caseMutation,
  'POST /api/execution/cases/{id}/notes': caseMutation,
  'POST /api/execution/cases/{id}/checklist': caseMutation,
  'PATCH /api/execution/cases/{id}/checklist/{itemId}': caseMutation,
  'POST /api/execution/cases/{id}/tasks': caseMutation,
  'GET /api/execution/cases/{id}/history': { schema: ref('ExecutionHistoryResponse'), paginated: true },
  'GET /api/execution/cases/opportunity-options': {
    schema: object({ id: uuid, title: text, company: object({ id: uuid, legalName: text }) }), paginated: true,
  },
  'GET /api/execution/cases/team-options': { schema: ref('ExecutionNamedTeam'), paginated: true },
  'GET /api/execution/cases/owner-options': { schema: ref('ExecutionNamedUser'), paginated: true },
  'GET /api/execution/cases/{id}/tasks': {
    schema: ref('ExecutionLinkedTaskSummary'), paginated: true,
    metaSchema: object({
      page: integer, limit: integer,
      hasNext: { type: 'boolean', description: 'More links may exist; unreadable tasks are omitted, so a page may be empty.' },
    }),
  },
};
