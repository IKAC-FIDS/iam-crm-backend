BEGIN;

-- Serialize normalization and index creation with company writes.
LOCK TABLE "companies" IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "companies"
    WHERE NULLIF(btrim(translate("nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '') IS NOT NULL
    GROUP BY "organizationId", btrim(translate("nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789'))
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate company national IDs exist within an organization; resolve duplicates before retrying this migration.'
      USING HINT = 'See docs/company-national-id-uniqueness.md. No company is deleted or merged automatically.';
  END IF;
END $$;

UPDATE "companies" SET "nationalId" = NULLIF(btrim(translate("nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '')
WHERE "nationalId" IS DISTINCT FROM NULLIF(btrim(translate("nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '');

CREATE UNIQUE INDEX "companies_organizationId_nationalId_key" ON "companies"("organizationId", "nationalId");

-- Keep direct/import writers canonical as well, not only the company HTTP DTO.
CREATE FUNCTION normalize_company_national_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."nationalId" := NULLIF(btrim(translate(NEW."nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '');
  RETURN NEW;
END $$;
CREATE TRIGGER "companies_normalize_national_id" BEFORE INSERT OR UPDATE OF "nationalId" ON "companies"
FOR EACH ROW EXECUTE FUNCTION normalize_company_national_id();

COMMIT;
