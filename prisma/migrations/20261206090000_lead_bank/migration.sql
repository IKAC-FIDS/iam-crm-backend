BEGIN;
CREATE TABLE "lead_bank_entries" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "legalName" TEXT NOT NULL,
  "normalizedName" TEXT NOT NULL,
  "nationalId" TEXT,
  "industryId" TEXT NOT NULL,
  "originalActivityGroup" TEXT,
  "importKey" TEXT,
  "sourceRow" INTEGER,
  "status" TEXT NOT NULL DEFAULT 'READY',
  "revision" INTEGER NOT NULL DEFAULT 1,
  "companyId" TEXT,
  "convertedAt" TIMESTAMP(3),
  "convertedById" TEXT,
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "lead_bank_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "lead_bank_entries_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "lead_bank_entries_industryId_fkey" FOREIGN KEY ("industryId") REFERENCES "industries"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "lead_bank_entries_companyId_organizationId_fkey" FOREIGN KEY ("companyId", "organizationId") REFERENCES "companies"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "lead_bank_entries_nationalId_check" CHECK ("nationalId" IS NULL OR "nationalId" ~ '^[0-9]{11}$'),
  CONSTRAINT "lead_bank_entries_conversion_check" CHECK (
    ("status" = 'READY' AND "companyId" IS NULL AND "convertedAt" IS NULL AND "convertedById" IS NULL)
    OR ("status" = 'CONVERTED' AND "companyId" IS NOT NULL AND "convertedAt" IS NOT NULL AND "convertedById" IS NOT NULL AND "nationalId" IS NOT NULL)
  )
);
CREATE UNIQUE INDEX "lead_bank_entries_organizationId_nationalId_key" ON "lead_bank_entries"("organizationId", "nationalId");
CREATE UNIQUE INDEX "lead_bank_entries_organizationId_importKey_key" ON "lead_bank_entries"("organizationId", "importKey");
CREATE INDEX "lead_bank_entries_organizationId_status_createdAt_idx" ON "lead_bank_entries"("organizationId", "status", "createdAt");
CREATE INDEX "lead_bank_entries_organizationId_normalizedName_idx" ON "lead_bank_entries"("organizationId", "normalizedName");
CREATE INDEX "lead_bank_entries_companyId_organizationId_idx" ON "lead_bank_entries"("companyId", "organizationId");

-- Register only; do not broaden existing roles automatically. Tenant admins
-- explicitly grant view/manage/convert from role management after deployment.
INSERT INTO "permissions" ("id", "action", "name", "description", "group", "isSystem", "isActive", "createdAt", "updatedAt")
VALUES
  (gen_random_uuid()::text, 'library:lead-bank:view', 'مشاهده بانک سرنخ‌ها', 'مشاهده بانک سرنخ‌ها', 'کتابخانه', true, true, now(), now()),
  (gen_random_uuid()::text, 'library:lead-bank:manage', 'مدیریت بانک سرنخ‌ها', 'ایجاد، ویرایش و حذف سرنخ خام', 'کتابخانه', true, true, now(), now()),
  (gen_random_uuid()::text, 'library:lead-bank:convert', 'انتقال سرنخ به فروش', 'استعلام، تعیین مالک و ایجاد شرکت از سرنخ', 'کتابخانه', true, true, now(), now())
ON CONFLICT ("action") DO NOTHING;
COMMIT;
