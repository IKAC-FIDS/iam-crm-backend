BEGIN;
ALTER TABLE "customer_request_types" ADD COLUMN "executionPipelineId" TEXT,
  ADD CONSTRAINT "customer_request_types_execution_pipeline_fk"
  FOREIGN KEY ("executionPipelineId", "organizationId") REFERENCES "execution_pipelines" ("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_requests" ADD COLUMN "executionPipelineId" TEXT, ADD COLUMN "executionStageId" TEXT,
  ADD CONSTRAINT "customer_requests_execution_stage_fk"
  FOREIGN KEY ("executionStageId", "executionPipelineId", "organizationId") REFERENCES "execution_stages" ("id", "pipelineId", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "customer_requests_stage_pair" CHECK (("executionStageId" IS NULL) = ("executionPipelineId" IS NULL));
ALTER TABLE "customer_request_status_history" ADD COLUMN "stageName" TEXT;
CREATE INDEX "customer_requests_execution_stage_idx" ON "customer_requests" ("executionStageId", "executionPipelineId", "organizationId");
CREATE INDEX "customer_request_types_execution_pipeline_idx" ON "customer_request_types" ("executionPipelineId", "organizationId");
COMMIT;
