-- Fixed, reviewed plan for the five duplicate pairs reported on 2026-12-05.
-- REPORT ONLY. No UPDATE/DELETE/INSERT, temporary tables, or schema changes.
-- Run using a superuser/BYPASSRLS connection. Keep the output private.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '120s';
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  pair record;
  fk record;
  field_name text;
  source_row jsonb;
  target_row jsonb;
  source_count bigint;
  target_count bigint;
  pair_count bigint;
  person_pair record;
  unique_index record;
  org_id constant text := '00000000-0000-4000-8000-000000000001';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'This report requires a superuser/BYPASSRLS connection so hidden relations cannot be missed.';
  END IF;

  RAISE NOTICE 'DRY RUN ONLY: no companies, people, or relations will be changed.';
  FOR pair IN
    SELECT * FROM (VALUES
      ('10101442993', 'a8288009-5773-4b1b-a2a8-1bf411710b59', 'facbe413-8d73-41f4-bf84-de5fe6f9b31f'),
      ('10320311482', '27a0914f-9565-4cfd-88f8-c785d3d79ea7', '8f808d11-c0f9-40a7-84aa-d7e72b31bd74'),
      ('10380072865', 'e7e785c9-0b59-4c31-977b-9c3b9cfb1c17', 'f8b646b7-1042-4000-887d-5276cfd091ea'),
      ('14006009520', '44d79513-74e1-4c2b-a6bc-efbb73d78541', 'b027e3f9-c64f-455b-ab86-5491828577d2'),
      ('14012522699', '6fc510c5-df62-4ab1-81e3-9e6e73ae2ca6', '29f0a7e3-1d69-459c-b715-396fb65e84b5')
    ) AS plan(national_id, source_id, target_id)
  LOOP
    SELECT to_jsonb(c) INTO source_row FROM companies c WHERE c.id = pair.source_id AND c."organizationId" = org_id;
    SELECT to_jsonb(c) INTO target_row FROM companies c WHERE c.id = pair.target_id AND c."organizationId" = org_id;
    IF source_row IS NULL OR target_row IS NULL THEN
      RAISE EXCEPTION 'A planned company is missing or belongs to another organization: % -> %', pair.source_id, pair.target_id;
    END IF;
    IF btrim(translate(source_row->>'nationalId', '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')) IS DISTINCT FROM pair.national_id
       OR btrim(translate(target_row->>'nationalId', '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')) IS DISTINCT FROM pair.national_id THEN
      RAISE EXCEPTION 'National ID changed since review; stop and review the plan: %', pair.national_id;
    END IF;
    IF target_row->>'archivedAt' IS NOT NULL THEN
      RAISE EXCEPTION 'The planned surviving company is now archived: %', pair.target_id;
    END IF;
    SELECT count(*) INTO pair_count FROM companies
    WHERE "organizationId" = org_id AND btrim(translate("nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')) = pair.national_id;
    IF pair_count <> 2 THEN
      RAISE EXCEPTION 'Expected exactly two companies for %, found %; review required.', pair.national_id, pair_count;
    END IF;

    RAISE NOTICE '============================================================';
    RAISE NOTICE 'PAIR national_id=%', pair.national_id;
    RAISE NOTICE 'KEEP  % | %', pair.target_id, target_row->>'legalName';
    RAISE NOTICE 'MERGE % | % | archived=%', pair.source_id, source_row->>'legalName', source_row->>'archivedAt';
    RAISE NOTICE 'Source leadCode=%; preserve a historical alias/audit trail during any future merge.', source_row->>'leadCode';

    FOREACH field_name IN ARRAY ARRAY[
      'legalName', 'brandName', 'registrationNo', 'registrationNumber', 'economicCode',
      'establishmentDate', 'foundedYear', 'companyType', 'ownership', 'activityStatus',
      'engagementStatus', 'engagementReason', 'nextReviewAt', 'activityGroup', 'marketSize',
      'industryId', 'industry', 'website', 'publicEmail', 'headOfficeProvince', 'headOfficeCity',
      'headOfficeAddress', 'postalCode', 'centralPhone', 'registeredCapital', 'employeeCount',
      'annualRevenue', 'ownerId', 'priority', 'stage', 'sourceId', 'source', 'nextActionDate',
      'researchCompletion', 'parentCompanyId', 'portalEnabled', 'logoObjectKey'
    ] LOOP
      IF NULLIF(btrim(source_row->>field_name), '') IS NOT NULL
         AND (source_row->field_name) IS DISTINCT FROM (target_row->field_name) THEN
        IF NULLIF(btrim(target_row->>field_name), '') IS NULL THEN
          RAISE NOTICE 'FILL_CANDIDATE field=% source=%', field_name, source_row->>field_name;
        ELSE
          RAISE NOTICE 'REVIEW_FIELD field=% KEEP=% MERGE=%', field_name, target_row->>field_name, source_row->>field_name;
        END IF;
      END IF;
    END LOOP;

    -- Discover every declared FK, including composite FKs and hierarchy links.
    FOR fk IN
      SELECT DISTINCT c.conrelid AS table_oid, c.conrelid::regclass AS table_name, a.attname AS column_name
      FROM pg_constraint c
      CROSS JOIN LATERAL unnest(c.conkey, c.confkey) AS k(source_number, target_number)
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.source_number
      JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = k.target_number
      WHERE c.contype = 'f' AND c.confrelid = 'companies'::regclass AND b.attname = 'id'
      ORDER BY table_name, column_name
    LOOP
      EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', fk.table_name, fk.column_name)
        INTO source_count USING pair.source_id;
      EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', fk.table_name, fk.column_name)
        INTO target_count USING pair.target_id;
      IF source_count > 0 OR target_count > 0 THEN
        RAISE NOTICE 'COMPANY_RELATION %.% KEEP=% MERGE=%', fk.table_name, fk.column_name, target_count, source_count;
      END IF;
      IF source_count > 0 THEN
        FOR unique_index IN SELECT indexrelid::regclass AS index_name, pg_get_indexdef(indexrelid) AS definition
          FROM pg_index WHERE indrelid = fk.table_oid AND indisunique
        LOOP
          RAISE NOTICE 'CHECK_UNIQUE % | %', unique_index.index_name, unique_index.definition;
        END LOOP;
      END IF;
    END LOOP;

    -- Matches are candidates for review, never automatic person deduplication.
    -- Same names with conflicting national codes must NOT be automatically merged.
    FOR person_pair IN
      SELECT s.id AS source_person, t.id AS target_person,
             s."fullName" AS source_name, t."fullName" AS target_name,
             CASE WHEN NULLIF(btrim(translate(s."nationalCode", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '') =
                            NULLIF(btrim(translate(t."nationalCode", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '')
                  THEN 'SAME_NATIONAL_CODE_REVIEW' ELSE 'SAME_NAME_REVIEW_ONLY' END AS reason
      FROM people s JOIN people t ON t."companyId" = pair.target_id
      WHERE s."companyId" = pair.source_id AND (
        NULLIF(btrim(translate(s."nationalCode", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '') =
        NULLIF(btrim(translate(t."nationalCode", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '')
        OR NULLIF(lower(btrim(s."fullName")), '') = NULLIF(lower(btrim(t."fullName")), '')
      )
      ORDER BY s.id, t.id
    LOOP
      RAISE NOTICE 'PERSON_MATCH % | KEEP=% (%) MERGE=% (%)', person_pair.reason,
        person_pair.target_person, person_pair.target_name, person_pair.source_person, person_pair.source_name;
    END LOOP;

    -- Include empty-string codes too: they can collide under the existing raw
    -- unique(companyId, nationalCode) constraint, unlike SQL NULL values.
    FOR person_pair IN
      SELECT array_agg(p.id ORDER BY p.id) AS person_ids, count(*) AS person_count
      FROM people p
      WHERE p."companyId" IN (pair.source_id, pair.target_id) AND p."nationalCode" IS NOT NULL
      GROUP BY btrim(translate(p."nationalCode", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789'))
      HAVING count(*) > 1
    LOOP
      RAISE NOTICE 'PERSON_CODE_COLLISION count=% person_ids=%; requires identity/data review before moving people.', person_pair.person_count, person_pair.person_ids;
    END LOOP;

    -- Inventory person children as well; moving companyId alone is not a safe merge.
    FOR fk IN
      SELECT DISTINCT c.conrelid::regclass AS table_name, a.attname AS column_name
      FROM pg_constraint c
      CROSS JOIN LATERAL unnest(c.conkey, c.confkey) AS k(source_number, target_number)
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.source_number
      JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = k.target_number
      WHERE c.contype = 'f' AND c.confrelid = 'people'::regclass AND b.attname = 'id'
      ORDER BY table_name, column_name
    LOOP
      EXECUTE format('SELECT count(*) FROM %s r JOIN people p ON r.%I = p.id WHERE p."companyId" = $1', fk.table_name, fk.column_name)
        INTO source_count USING pair.source_id;
      EXECUTE format('SELECT count(*) FROM %s r JOIN people p ON r.%I = p.id WHERE p."companyId" = $1', fk.table_name, fk.column_name)
        INTO target_count USING pair.target_id;
      IF source_count > 0 OR target_count > 0 THEN
        RAISE NOTICE 'PERSON_RELATION %.% KEEP=% MERGE=%', fk.table_name, fk.column_name, target_count, source_count;
      END IF;
    END LOOP;
  END LOOP;
  RAISE NOTICE 'REPORT COMPLETE. Nothing changed. Counts cover declared FKs only; JSON/text references and external integrations require separate review.';
END $$;

ROLLBACK;
