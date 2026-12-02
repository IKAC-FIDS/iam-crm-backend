CREATE TABLE "task_user_preferences" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "isPinned" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "task_user_preferences_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "task_user_preferences_organizationId_userId_taskId_key"
  ON "task_user_preferences"("organizationId", "userId", "taskId");
CREATE INDEX "task_user_preferences_organizationId_userId_isPinned_idx"
  ON "task_user_preferences"("organizationId", "userId", "isPinned");

ALTER TABLE "task_user_preferences"
  ADD CONSTRAINT "task_user_preferences_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "task_user_preferences"
  ADD CONSTRAINT "task_user_preferences_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "task_user_preferences"
  ADD CONSTRAINT "task_user_preferences_taskId_fkey"
  FOREIGN KEY ("taskId") REFERENCES "tasks"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
