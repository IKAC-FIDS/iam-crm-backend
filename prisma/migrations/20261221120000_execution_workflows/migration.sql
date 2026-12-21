-- Additive rollout: no existing CRM data is removed or rewritten.
BEGIN;

-- CreateEnum
CREATE TYPE "ExecutionCaseStatus" AS ENUM ('ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ExecutionStageOutcome" AS ENUM ('COMPLETED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "FileAttachmentEntityType" ADD VALUE 'EXECUTION_CASE';

-- CreateTable
CREATE TABLE "execution_pipelines" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "defaultTeamId" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "execution_pipelines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "execution_stages" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "pipelineId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "color" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isInitial" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "outcome" "ExecutionStageOutcome",
    "maxDurationDays" INTEGER,
    "requireChecklist" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "execution_stages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "execution_transitions" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "pipelineId" TEXT NOT NULL,
    "fromStageId" TEXT NOT NULL,
    "toStageId" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "requireNote" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "execution_transitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "execution_cases" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "pipelineId" TEXT NOT NULL,
    "stageId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "scopeOfWork" TEXT,
    "location" TEXT,
    "customerContact" TEXT,
    "priority" "Priority" NOT NULL DEFAULT 'MEDIUM',
    "status" "ExecutionCaseStatus" NOT NULL DEFAULT 'ACTIVE',
    "holdReason" TEXT,
    "completionSummary" TEXT,
    "ownerId" TEXT,
    "teamId" TEXT,
    "plannedStartAt" TIMESTAMP(3),
    "dueAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "stageEnteredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "execution_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "execution_case_histories" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "note" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "execution_case_histories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "execution_checklist_items" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "isRequired" BOOLEAN NOT NULL DEFAULT true,
    "isCompleted" BOOLEAN NOT NULL DEFAULT false,
    "completedById" TEXT,
    "completedAt" TIMESTAMP(3),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "execution_checklist_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "execution_task_links" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "execution_task_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "execution_pipelines_organizationId_isActive_idx" ON "execution_pipelines"("organizationId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "execution_pipelines_id_organizationId_key" ON "execution_pipelines"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "execution_pipelines_organizationId_code_key" ON "execution_pipelines"("organizationId", "code");

-- CreateIndex
CREATE INDEX "execution_stages_organizationId_pipelineId_sortOrder_idx" ON "execution_stages"("organizationId", "pipelineId", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "execution_stages_id_pipelineId_organizationId_key" ON "execution_stages"("id", "pipelineId", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "execution_stages_pipelineId_code_key" ON "execution_stages"("pipelineId", "code");

-- CreateIndex
CREATE INDEX "execution_transitions_organizationId_pipelineId_idx" ON "execution_transitions"("organizationId", "pipelineId");

-- CreateIndex
CREATE UNIQUE INDEX "execution_transitions_pipelineId_fromStageId_toStageId_key" ON "execution_transitions"("pipelineId", "fromStageId", "toStageId");

-- CreateIndex
CREATE INDEX "execution_cases_organizationId_pipelineId_stageId_idx" ON "execution_cases"("organizationId", "pipelineId", "stageId");

-- CreateIndex
CREATE INDEX "execution_cases_organizationId_opportunityId_idx" ON "execution_cases"("organizationId", "opportunityId");

-- CreateIndex
CREATE INDEX "execution_cases_organizationId_ownerId_status_idx" ON "execution_cases"("organizationId", "ownerId", "status");

-- CreateIndex
CREATE INDEX "execution_cases_organizationId_teamId_status_idx" ON "execution_cases"("organizationId", "teamId", "status");

-- CreateIndex
CREATE INDEX "execution_cases_organizationId_createdById_idx" ON "execution_cases"("organizationId", "createdById");

-- CreateIndex
CREATE INDEX "execution_cases_organizationId_dueAt_idx" ON "execution_cases"("organizationId", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "execution_cases_id_organizationId_key" ON "execution_cases"("id", "organizationId");

-- CreateIndex
CREATE INDEX "execution_case_histories_organizationId_caseId_createdAt_idx" ON "execution_case_histories"("organizationId", "caseId", "createdAt");

-- CreateIndex
CREATE INDEX "execution_checklist_items_organizationId_caseId_idx" ON "execution_checklist_items"("organizationId", "caseId");

-- CreateIndex
CREATE INDEX "execution_task_links_organizationId_caseId_idx" ON "execution_task_links"("organizationId", "caseId");

-- CreateIndex
CREATE UNIQUE INDEX "execution_task_links_caseId_taskId_key" ON "execution_task_links"("caseId", "taskId");

-- CreateIndex
CREATE UNIQUE INDEX "opportunities_id_organizationId_key" ON "opportunities"("id", "organizationId");

-- AddForeignKey
ALTER TABLE "execution_pipelines" ADD CONSTRAINT "execution_pipelines_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_pipelines" ADD CONSTRAINT "execution_pipelines_defaultTeamId_organizationId_fkey" FOREIGN KEY ("defaultTeamId", "organizationId") REFERENCES "teams"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_stages" ADD CONSTRAINT "execution_stages_pipelineId_organizationId_fkey" FOREIGN KEY ("pipelineId", "organizationId") REFERENCES "execution_pipelines"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_transitions" ADD CONSTRAINT "execution_transitions_pipelineId_organizationId_fkey" FOREIGN KEY ("pipelineId", "organizationId") REFERENCES "execution_pipelines"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_transitions" ADD CONSTRAINT "execution_transitions_fromStageId_pipelineId_organizationI_fkey" FOREIGN KEY ("fromStageId", "pipelineId", "organizationId") REFERENCES "execution_stages"("id", "pipelineId", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_transitions" ADD CONSTRAINT "execution_transitions_toStageId_pipelineId_organizationId_fkey" FOREIGN KEY ("toStageId", "pipelineId", "organizationId") REFERENCES "execution_stages"("id", "pipelineId", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_cases" ADD CONSTRAINT "execution_cases_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_cases" ADD CONSTRAINT "execution_cases_opportunityId_organizationId_fkey" FOREIGN KEY ("opportunityId", "organizationId") REFERENCES "opportunities"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_cases" ADD CONSTRAINT "execution_cases_pipelineId_organizationId_fkey" FOREIGN KEY ("pipelineId", "organizationId") REFERENCES "execution_pipelines"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_cases" ADD CONSTRAINT "execution_cases_stageId_pipelineId_organizationId_fkey" FOREIGN KEY ("stageId", "pipelineId", "organizationId") REFERENCES "execution_stages"("id", "pipelineId", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_cases" ADD CONSTRAINT "execution_cases_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_cases" ADD CONSTRAINT "execution_cases_teamId_organizationId_fkey" FOREIGN KEY ("teamId", "organizationId") REFERENCES "teams"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_case_histories" ADD CONSTRAINT "execution_case_histories_caseId_organizationId_fkey" FOREIGN KEY ("caseId", "organizationId") REFERENCES "execution_cases"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_checklist_items" ADD CONSTRAINT "execution_checklist_items_caseId_organizationId_fkey" FOREIGN KEY ("caseId", "organizationId") REFERENCES "execution_cases"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_task_links" ADD CONSTRAINT "execution_task_links_caseId_organizationId_fkey" FOREIGN KEY ("caseId", "organizationId") REFERENCES "execution_cases"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_task_links" ADD CONSTRAINT "execution_task_links_taskId_organizationId_fkey" FOREIGN KEY ("taskId", "organizationId") REFERENCES "tasks"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Protect configuration invariants even outside the API.
CREATE UNIQUE INDEX "execution_stages_one_initial_per_pipeline"
  ON "execution_stages" ("pipelineId") WHERE "isInitial" = true;
ALTER TABLE "execution_stages" ADD CONSTRAINT "execution_stage_initial_check"
  CHECK (NOT "isInitial" OR ("isActive" AND "outcome" IS NULL));
ALTER TABLE "execution_stages" ADD CONSTRAINT "execution_stage_duration_check"
  CHECK ("maxDurationDays" IS NULL OR "maxDurationDays" > 0);
ALTER TABLE "execution_transitions" ADD CONSTRAINT "execution_transition_distinct_check"
  CHECK ("fromStageId" <> "toStageId");
ALTER TABLE "execution_cases" ADD CONSTRAINT "execution_case_assignment_check"
  CHECK ("ownerId" IS NOT NULL OR "teamId" IS NOT NULL);
ALTER TABLE "execution_cases" ADD CONSTRAINT "execution_case_dates_check"
  CHECK ("plannedStartAt" IS NULL OR "dueAt" IS NULL OR "plannedStartAt" <= "dueAt");

-- Conservative rollout: publish the permission catalog, but grant only to
-- existing SYSTEM ADMIN roles. Tenant/custom roles are configured explicitly.
INSERT INTO "permissions" ("id", "action", "name", "description", "group", "isSystem", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, action, description, description, 'فرآیندهای اجرایی', true, true, now(), now()
FROM (VALUES
  ('execution-pipeline:view', 'مشاهده پایپلاین‌های اجرایی'),
  ('execution-pipeline:manage', 'مدیریت پایپلاین‌ها، مراحل و مسیرهای اجرایی'),
  ('execution-case:view', 'مشاهده پرونده‌های اجرایی خود و ایجادشده توسط خود'),
  ('execution-case:view-team', 'گسترش دامنه مشاهده پرونده‌های اجرایی به تیم عضویت فعال'),
  ('execution-case:view-organization', 'گسترش دامنه مشاهده پرونده‌های اجرایی به کل سازمان'),
  ('execution-case:create', 'ایجاد پرونده اجرایی از فرصت فروش'),
  ('execution-case:update', 'ویرایش پرونده اجرایی، چک‌لیست، یادداشت و ارتباط تسک'),
  ('execution-case:assign', 'واگذاری پرونده اجرایی به تیم و مسئول'),
  ('execution-case:change-stage', 'تغییر مرحله پرونده اجرایی در مسیرهای مجاز'),
  ('execution-case:close', 'تکمیل یا لغو پرونده اجرایی در مرحله پایانی')
) AS catalog(action, description)
ON CONFLICT ("action") DO NOTHING;

INSERT INTO "role_permissions" ("id", "role", "roleId", "permissionId", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, 'ADMIN'::"UserRole", r."id", p."id", now(), now()
FROM "roles" r CROSS JOIN "permissions" p
WHERE r."code" = 'ADMIN' AND r."scope" = 'SYSTEM' AND r."organizationId" IS NULL
  AND p."action" IN (
    'execution-pipeline:view', 'execution-pipeline:manage', 'execution-case:view',
    'execution-case:view-team', 'execution-case:view-organization', 'execution-case:create',
    'execution-case:update', 'execution-case:assign', 'execution-case:change-stage', 'execution-case:close'
  )
ON CONFLICT DO NOTHING;

-- Invalidate resolved authorization snapshots after publishing default grants.
UPDATE "organizations" SET "authorizationVersion" = "authorizationVersion" + 1;
COMMIT;
