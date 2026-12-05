\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply false
\endif

-- Narrow, approved cleanup. Default: simulate writes then ROLLBACK.
-- Never use for other companies. APPLY requires backup and all writers paused.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
LOCK TABLE companies, people IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  pair record;
  source_row jsonb;
  target_row jsonb;
  person_row record;
  fk record;
  generic_table record;
  n bigint;
  deleted_people integer := 0;
  deleted_companies integer := 0;
  org_id constant text := '00000000-0000-4000-8000-000000000001';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'A superuser/BYPASSRLS connection is required.';
  END IF;

  -- Stable parent/person locks block new FK references during this transaction.
  PERFORM id FROM companies WHERE id IN (
    'a8288009-5773-4b1b-a2a8-1bf411710b59', 'facbe413-8d73-41f4-bf84-de5fe6f9b31f',
    '6fc510c5-df62-4ab1-81e3-9e6e73ae2ca6', '29f0a7e3-1d69-459c-b715-396fb65e84b5',
    'b027e3f9-c64f-455b-ab86-5491828577d2', '44d79513-74e1-4c2b-a6bc-efbb73d78541'
  ) ORDER BY id FOR UPDATE;
  PERFORM id FROM people WHERE "companyId" IN (
    'a8288009-5773-4b1b-a2a8-1bf411710b59', 'facbe413-8d73-41f4-bf84-de5fe6f9b31f',
    '6fc510c5-df62-4ab1-81e3-9e6e73ae2ca6', '29f0a7e3-1d69-459c-b715-396fb65e84b5',
    'b027e3f9-c64f-455b-ab86-5491828577d2', '44d79513-74e1-4c2b-a6bc-efbb73d78541'
  ) ORDER BY id FOR UPDATE;

  FOR pair IN SELECT * FROM (VALUES
    ('10101442993', 'a8288009-5773-4b1b-a2a8-1bf411710b59', 'facbe413-8d73-41f4-bf84-de5fe6f9b31f', 'ARCHIVED', 3),
    ('14012522699', '6fc510c5-df62-4ab1-81e3-9e6e73ae2ca6', '29f0a7e3-1d69-459c-b715-396fb65e84b5', 'ARCHIVED', 0),
    ('14006009520', 'b027e3f9-c64f-455b-ab86-5491828577d2', '44d79513-74e1-4c2b-a6bc-efbb73d78541', 'NO_LOGO_POSTBANK', 15)
  ) AS plan(national_id, source_id, target_id, delete_policy, expected_people)
  LOOP
    SELECT to_jsonb(c) INTO source_row FROM companies c WHERE c.id = pair.source_id AND c."organizationId" = org_id;
    SELECT to_jsonb(c) INTO target_row FROM companies c WHERE c.id = pair.target_id AND c."organizationId" = org_id;
    IF source_row IS NULL OR target_row IS NULL THEN
      RAISE EXCEPTION 'Reviewed source/target is missing or out of tenant scope. Stop; do not broaden the ID list.';
    END IF;
    IF target_row->>'archivedAt' IS NOT NULL THEN
      RAISE EXCEPTION 'The surviving company must remain active: %', pair.target_id;
    END IF;
    IF pair.delete_policy = 'ARCHIVED' THEN
      IF source_row->>'archivedAt' IS NULL THEN RAISE EXCEPTION 'Reviewed source must remain archived: %', pair.source_id; END IF;
    ELSIF pair.delete_policy = 'NO_LOGO_POSTBANK' THEN
      IF pair.source_id <> 'b027e3f9-c64f-455b-ab86-5491828577d2'
         OR pair.target_id <> '44d79513-74e1-4c2b-a6bc-efbb73d78541'
         OR pair.national_id <> '14006009520'
         OR source_row->>'archivedAt' IS NOT NULL
         OR NULLIF(btrim(source_row->>'logoObjectKey'), '') IS NOT NULL
         OR NULLIF(btrim(target_row->>'logoObjectKey'), '') IS NULL THEN
        RAISE EXCEPTION 'Postbank exception no longer matches the reviewed active no-logo source and logo-bearing survivor; stop.';
      END IF;
    ELSE
      RAISE EXCEPTION 'Unapproved company deletion policy.';
    END IF;
    IF btrim(translate(source_row->>'nationalId', '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')) IS DISTINCT FROM pair.national_id
       OR btrim(translate(target_row->>'nationalId', '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')) IS DISTINCT FROM pair.national_id THEN
      RAISE EXCEPTION 'Reviewed national ID changed. Stop and review.';
    END IF;

    RAISE NOTICE 'KEEP % | DELETE REVIEWED % | POLICY %', pair.target_id, pair.source_id, pair.delete_policy;
    SELECT count(*) INTO n FROM people WHERE "companyId" = pair.source_id;
    IF n <> pair.expected_people THEN
      RAISE EXCEPTION 'Person count changed for company %: expected %, found %. Stop and review.', pair.source_id, pair.expected_people, n;
    END IF;
    FOR person_row IN SELECT * FROM people WHERE "companyId" = pair.source_id ORDER BY id
    LOOP
        -- Approved policy: remove ALL people belonging to the source company.
        -- Do not let ON DELETE CASCADE silently destroy other dependent records.
        FOR fk IN
          SELECT DISTINCT c.conrelid::regclass AS table_name, a.attname AS column_name
          FROM pg_constraint c
          CROSS JOIN LATERAL unnest(c.conkey, c.confkey) AS k(source_number, target_number)
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.source_number
          JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = k.target_number
          WHERE c.contype = 'f' AND c.confrelid = 'people'::regclass AND b.attname = 'id'
        LOOP
          EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', fk.table_name, fk.column_name) INTO n USING person_row.id;
          IF n > 0 THEN
            RAISE EXCEPTION 'Person % has % references in %.%; cleanup aborted without commit.', person_row.id, n, fk.table_name, fk.column_name;
          END IF;
        END LOOP;

        -- Generic entity references have no FK; never leave an active dangling link.
        FOR generic_table IN
          SELECT c.oid::regclass AS table_name
          FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
          WHERE ns.nspname = 'public' AND c.relkind IN ('r', 'p')
            AND c.relname NOT IN ('audit_logs', 'audit_log_archives', 'notifications')
            AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'entityId' AND NOT a.attisdropped)
            AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'entityType' AND NOT a.attisdropped)
        LOOP
          EXECUTE format('SELECT count(*) FROM %s WHERE "entityId" = $1 AND upper("entityType"::text) = ''PERSON''', generic_table.table_name) INTO n USING person_row.id;
          IF n > 0 THEN RAISE EXCEPTION 'Person % has generic references in %; manual review required.', person_row.id, generic_table.table_name; END IF;
        END LOOP;

        INSERT INTO audit_logs (id, "entityType", "entityId", action, "before", metadata, "organizationId", "actorType", source, result, "createdAt")
        VALUES (gen_random_uuid()::text, 'person', person_row.id, 'maintenance.reviewed_company.person_deleted', to_jsonb(person_row),
          jsonb_build_object('sourceCompanyId', pair.source_id, 'survivingCompanyId', pair.target_id, 'policy', 'delete_all_source_people_explicitly_approved'), org_id, 'SYSTEM', 'SYSTEM', 'SUCCESS', now());
        DELETE FROM people WHERE id = person_row.id AND "companyId" = pair.source_id;
        GET DIAGNOSTICS n = ROW_COUNT;
        IF n <> 1 THEN RAISE EXCEPTION 'Unexpected person deletion count; rollback required.'; END IF;
        deleted_people := deleted_people + 1;
        RAISE NOTICE 'DELETE SOURCE PERSON % | %', person_row.id, person_row."fullName";
    END LOOP;

    -- Require ZERO remaining FK relations, regardless of their cascade behavior.
    FOR fk IN
      SELECT DISTINCT c.conrelid::regclass AS table_name, a.attname AS column_name
      FROM pg_constraint c
      CROSS JOIN LATERAL unnest(c.conkey, c.confkey) AS k(source_number, target_number)
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.source_number
      JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = k.target_number
      WHERE c.contype = 'f' AND c.confrelid = 'companies'::regclass AND b.attname = 'id'
    LOOP
      EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', fk.table_name, fk.column_name) INTO n USING pair.source_id;
      IF n > 0 THEN RAISE EXCEPTION 'Company % still has % references in %.%; refusing deletion.', pair.source_id, n, fk.table_name, fk.column_name; END IF;
    END LOOP;
    FOR generic_table IN
      SELECT c.oid::regclass AS table_name
      FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
      WHERE ns.nspname = 'public' AND c.relkind IN ('r', 'p')
        AND c.relname NOT IN ('audit_logs', 'audit_log_archives', 'notifications')
        AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'entityId' AND NOT a.attisdropped)
        AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'entityType' AND NOT a.attisdropped)
    LOOP
      EXECUTE format('SELECT count(*) FROM %s WHERE "entityId" = $1 AND upper("entityType"::text) = ''COMPANY''', generic_table.table_name) INTO n USING pair.source_id;
      IF n > 0 THEN RAISE EXCEPTION 'Company % has generic references in %; manual review required.', pair.source_id, generic_table.table_name; END IF;
    END LOOP;
    INSERT INTO audit_logs (id, "entityType", "entityId", action, "before", metadata, "organizationId", "actorType", source, result, "createdAt")
    VALUES (gen_random_uuid()::text, 'company', pair.source_id, 'maintenance.reviewed_duplicate_company.deleted', source_row,
      jsonb_build_object('survivingCompanyId', pair.target_id, 'sourceLeadCode', source_row->>'leadCode', 'deletePolicy', pair.delete_policy, 'policy', 'keep_survivor_unchanged'), org_id, 'SYSTEM', 'SYSTEM', 'SUCCESS', now());
    DELETE FROM companies WHERE id = pair.source_id AND "organizationId" = org_id AND (
      (pair.delete_policy = 'ARCHIVED' AND "archivedAt" IS NOT NULL)
      OR (pair.delete_policy = 'NO_LOGO_POSTBANK' AND id = 'b027e3f9-c64f-455b-ab86-5491828577d2' AND "archivedAt" IS NULL AND NULLIF(btrim("logoObjectKey"), '') IS NULL)
    );
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> 1 THEN RAISE EXCEPTION 'Unexpected company deletion count; rollback required.'; END IF;
    deleted_companies := deleted_companies + 1;
  END LOOP;
  IF deleted_companies <> 3 OR deleted_people <> 18 THEN
    RAISE EXCEPTION 'Unexpected final counts; rollback required. Companies=% people=%', deleted_companies, deleted_people;
  END IF;
  RAISE NOTICE 'SIMULATED RESULT companies_deleted=% people_deleted=% people_transferred=0', deleted_companies, deleted_people;
END $$;

\if :apply
  COMMIT;
  \echo 'APPLIED. Review audit logs and duplicate preflight. Do not deploy the unique migration while active duplicates remain.'
\else
  ROLLBACK;
  \echo 'DRY RUN ROLLED BACK. Nothing was persisted. Do not pass apply=true until backup, review, and maintenance are complete.'
\endif
