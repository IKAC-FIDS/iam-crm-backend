\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply false
\endif

-- Approved fixed pair only. WRITE simulation, ROLLBACK by default.
-- Before apply: fresh verified backup and pause ALL database writers.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
LOCK TABLE companies, people IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE reviewed_sarafi_session (unused boolean) ON COMMIT DROP;

CREATE FUNCTION pg_temp.sarafi_assert_no_refs(parent_table regclass, record_id text, entity_kind text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE fk record; generic_table record; n bigint;
BEGIN
  FOR fk IN
    SELECT DISTINCT c.conrelid::regclass AS table_name, attr.attname AS column_name
    FROM pg_constraint c
    CROSS JOIN LATERAL unnest(c.conkey, c.confkey) AS k(source_number, target_number)
    JOIN pg_attribute attr ON attr.attrelid = c.conrelid AND attr.attnum = k.source_number
    JOIN pg_attribute target_attr ON target_attr.attrelid = c.confrelid AND target_attr.attnum = k.target_number
    WHERE c.contype = 'f' AND c.confrelid = parent_table AND target_attr.attname = 'id'
  LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', fk.table_name, fk.column_name) INTO n USING record_id;
    IF n > 0 THEN
      RAISE EXCEPTION 'Record % has % references in %.%; no cascade or SET NULL is approved.', record_id, n, fk.table_name, fk.column_name;
    END IF;
  END LOOP;
  FOR generic_table IN
    SELECT c.oid::regclass AS table_name FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND c.relname NOT IN ('audit_logs', 'audit_log_archives', 'notifications')
      AND EXISTS (SELECT 1 FROM pg_attribute attr WHERE attr.attrelid = c.oid AND attr.attname = 'entityId' AND NOT attr.attisdropped)
      AND EXISTS (SELECT 1 FROM pg_attribute attr WHERE attr.attrelid = c.oid AND attr.attname = 'entityType' AND NOT attr.attisdropped)
  LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE "entityId" = $1 AND upper("entityType"::text) = $2', generic_table.table_name)
      INTO n USING record_id, entity_kind;
    IF n > 0 THEN RAISE EXCEPTION 'Record % has generic references in %; manual review required.', record_id, generic_table.table_name; END IF;
  END LOOP;
END $$;

DO $$
DECLARE
  org_id constant text := '00000000-0000-4000-8000-000000000001';
  source_id constant text := '27a0914f-9565-4cfd-88f8-c785d3d79ea7';
  target_id constant text := '8f808d11-c0f9-40a7-84aa-d7e72b31bd74';
  source_row jsonb; target_row jsonb; target_people jsonb;
  person_row record; n bigint; deleted_people integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'A superuser/BYPASSRLS connection is required.';
  END IF;
  PERFORM id FROM companies WHERE id IN (source_id, target_id) ORDER BY id FOR UPDATE;
  PERFORM id FROM people WHERE "companyId" IN (source_id, target_id) ORDER BY id FOR UPDATE;
  SELECT to_jsonb(c) INTO source_row FROM companies c WHERE c.id = source_id AND c."organizationId" = org_id;
  SELECT to_jsonb(c) INTO target_row FROM companies c WHERE c.id = target_id AND c."organizationId" = org_id;
  IF source_row IS NULL OR target_row IS NULL
     OR source_row->>'archivedAt' IS NOT NULL OR target_row->>'archivedAt' IS NOT NULL THEN
    RAISE EXCEPTION 'Both reviewed companies must exist in the approved organization and remain active.';
  END IF;
  IF btrim(translate(source_row->>'nationalId', '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')) IS DISTINCT FROM '10320311482'
     OR btrim(translate(target_row->>'nationalId', '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')) IS DISTINCT FROM '10320311482' THEN
    RAISE EXCEPTION 'Reviewed company national ID changed; stop.';
  END IF;
  SELECT count(*) INTO n FROM people WHERE "companyId" = source_id;
  IF n <> 5 THEN RAISE EXCEPTION 'Expected 5 source people, found %; stop for review.', n; END IF;
  SELECT count(*) INTO n FROM people WHERE "companyId" = target_id;
  IF n <> 5 THEN RAISE EXCEPTION 'Expected 5 retained people, found %; stop for review.', n; END IF;
  SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) INTO target_people FROM people p WHERE p."companyId" = target_id;
  RAISE NOTICE 'KEEP % | DELETE % | NATIONAL ID 10320311482 | NO TRANSFERS', target_id, source_id;

  FOR person_row IN SELECT * FROM people WHERE "companyId" = source_id ORDER BY id LOOP
    PERFORM pg_temp.sarafi_assert_no_refs('people'::regclass, person_row.id, 'PERSON');
    INSERT INTO audit_logs (id, "entityType", "entityId", action, "before", metadata, "organizationId", "actorType", source, result, "createdAt")
    VALUES (gen_random_uuid()::text, 'person', person_row.id, 'maintenance.reviewed_company.person_deleted', to_jsonb(person_row),
      jsonb_build_object('maintenancePlan', 'reviewed-sarafi-company-cleanup', 'sourceCompanyId', source_id,
        'survivingCompanyId', target_id, 'policy', 'delete_all_source_people_explicitly_approved'),
      org_id, 'SYSTEM', 'SYSTEM', 'SUCCESS', now());
    DELETE FROM people WHERE id = person_row.id AND "companyId" = source_id;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> 1 THEN RAISE EXCEPTION 'Person deletion count mismatch.'; END IF;
    deleted_people := deleted_people + 1;
    RAISE NOTICE 'DELETE SOURCE PERSON % | %', person_row.id, person_row."fullName";
  END LOOP;

  PERFORM pg_temp.sarafi_assert_no_refs('companies'::regclass, source_id, 'COMPANY');
  INSERT INTO audit_logs (id, "entityType", "entityId", action, "before", metadata, "organizationId", "actorType", source, result, "createdAt")
  VALUES (gen_random_uuid()::text, 'company', source_id, 'maintenance.reviewed_duplicate_company.deleted', source_row,
    jsonb_build_object('maintenancePlan', 'reviewed-sarafi-company-cleanup', 'survivingCompanyId', target_id,
      'sourceLeadCode', source_row->>'leadCode', 'policy', 'keep_survivor_unchanged_no_transfers'),
    org_id, 'SYSTEM', 'SYSTEM', 'SUCCESS', now());
  DELETE FROM companies WHERE id = source_id AND "organizationId" = org_id AND "archivedAt" IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 OR deleted_people <> 5 THEN RAISE EXCEPTION 'Final cleanup counts differ from approved scope.'; END IF;
  IF (SELECT to_jsonb(c) FROM companies c WHERE c.id = target_id) IS DISTINCT FROM target_row
     OR (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM people p WHERE p."companyId" = target_id) IS DISTINCT FROM target_people THEN
    RAISE EXCEPTION 'Retained company or people changed; rollback required.';
  END IF;
  RAISE NOTICE 'SIMULATED RESULT companies_deleted=1 people_deleted=% people_transferred=0 survivor_unchanged=true', deleted_people;
END $$;

\if :apply
  COMMIT;
  \echo 'APPLIED. Sarafi cleanup committed. Run national-ID duplicate preflight; require zero rows before migration deployment.'
\else
  ROLLBACK;
  \echo 'DRY RUN ROLLED BACK. Nothing persisted. Review deleted person IDs; fresh backup and paused writers required before apply.'
\endif
