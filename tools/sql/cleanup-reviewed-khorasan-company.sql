\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply false
\endif

-- Approved scope: move ONE meeting and ONE opportunity; delete the exact
-- duplicate company plus its 14 people and 5 activities. Default ROLLBACK.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
LOCK TABLE companies, people, activities, opportunities, meetings, meeting_attendees IN SHARE ROW EXCLUSIVE MODE;

-- Session-only helpers, all rolled back in simulation. Nothing is installed
-- permanently; the psql connection exits after this script.
CREATE TEMP TABLE reviewed_cleanup_session (unused boolean) ON COMMIT DROP;

CREATE FUNCTION pg_temp.assert_no_fk(parent_table regclass, record_id text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE fk record; n bigint;
BEGIN
  FOR fk IN
    SELECT DISTINCT c.conrelid::regclass AS table_name, a.attname AS column_name
    FROM pg_constraint c
    CROSS JOIN LATERAL unnest(c.conkey, c.confkey) AS k(source_number, target_number)
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.source_number
    JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = k.target_number
    WHERE c.contype = 'f' AND c.confrelid = parent_table AND b.attname = 'id'
  LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', fk.table_name, fk.column_name) INTO n USING record_id;
    IF n > 0 THEN RAISE EXCEPTION 'Record % still has % references in %.%; no cascade deletion is approved.', record_id, n, fk.table_name, fk.column_name; END IF;
  END LOOP;
END $$;

CREATE FUNCTION pg_temp.assert_no_generic_refs(record_id text, entity_kind text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE t record; n bigint;
BEGIN
  FOR t IN
    SELECT c.oid::regclass AS table_name FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND c.relname NOT IN ('audit_logs', 'audit_log_archives', 'notifications')
      AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'entityId' AND NOT a.attisdropped)
      AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'entityType' AND NOT a.attisdropped)
  LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE "entityId" = $1 AND upper("entityType"::text) = $2', t.table_name) INTO n USING record_id, entity_kind;
    IF n > 0 THEN RAISE EXCEPTION 'Record % has generic references in %; review required.', record_id, t.table_name; END IF;
  END LOOP;
END $$;

CREATE FUNCTION pg_temp.reviewed_audit(kind text, record_id text, event text, snapshot jsonb, detail jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO audit_logs (id, "entityType", "entityId", action, "before", metadata, "organizationId", "actorType", source, result, "createdAt")
  VALUES (gen_random_uuid()::text, kind, record_id, event, snapshot,
    detail || jsonb_build_object('maintenancePlan', 'reviewed-khorasan-company-cleanup'),
    '00000000-0000-4000-8000-000000000001', 'SYSTEM', 'SYSTEM', 'SUCCESS', now());
END $$;

DO $$
DECLARE
  org_id constant text := '00000000-0000-4000-8000-000000000001';
  source_id constant text := 'e7e785c9-0b59-4c31-977b-9c3b9cfb1c17';
  target_id constant text := 'f8b646b7-1042-4000-887d-5276cfd091ea';
  meeting_id constant text := '2ba657c2-4780-4752-900f-cec2221b0a76';
  opportunity_id constant text := 'eaba9280-3966-4f96-8cc7-ef6e721cffe5';
  source_row jsonb; target_row jsonb; meeting_row jsonb; opportunity_row jsonb;
  p record; activity_row record; fk record; counterpart text; matches bigint; n bigint;
  deleted_people integer := 0; deleted_activities integer := 0; remapped_attendees integer := 0;
  normalized_code text;
  identity_policy text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'A superuser/BYPASSRLS connection is required.';
  END IF;
  PERFORM id FROM companies WHERE id IN (source_id, target_id) ORDER BY id FOR UPDATE;
  PERFORM id FROM people WHERE "companyId" IN (source_id, target_id) ORDER BY id FOR UPDATE;
  PERFORM id FROM activities WHERE "companyId" = source_id ORDER BY id FOR UPDATE;
  PERFORM id FROM meetings WHERE id = meeting_id FOR UPDATE;
  PERFORM id FROM opportunities WHERE id = opportunity_id FOR UPDATE;

  SELECT to_jsonb(c) INTO source_row FROM companies c WHERE c.id = source_id AND c."organizationId" = org_id;
  SELECT to_jsonb(c) INTO target_row FROM companies c WHERE c.id = target_id AND c."organizationId" = org_id;
  IF source_row IS NULL OR target_row IS NULL OR source_row->>'archivedAt' IS NOT NULL OR target_row->>'archivedAt' IS NOT NULL THEN
    RAISE EXCEPTION 'Reviewed source/target must both exist in the approved organization and remain active.';
  END IF;
  IF btrim(translate(source_row->>'nationalId', '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')) IS DISTINCT FROM '10380072865'
     OR btrim(translate(target_row->>'nationalId', '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')) IS DISTINCT FROM '10380072865' THEN
    RAISE EXCEPTION 'Reviewed company national ID changed; stop.';
  END IF;
  SELECT to_jsonb(m) INTO meeting_row FROM meetings m WHERE m.id = meeting_id AND m."organizationId" = org_id AND m."companyId" = source_id;
  SELECT to_jsonb(o) INTO opportunity_row FROM opportunities o WHERE o.id = opportunity_id AND o."organizationId" = org_id AND o."companyId" = source_id;
  IF meeting_row IS NULL OR opportunity_row IS NULL THEN
    RAISE EXCEPTION 'The selected meeting/opportunity does not belong to the approved source organization/company. Nothing may be deleted.';
  END IF;
  SELECT count(*) INTO n FROM people WHERE "companyId" = source_id;
  IF n <> 14 THEN RAISE EXCEPTION 'Expected 14 source people, found %; stop.', n; END IF;
  SELECT count(*) INTO n FROM activities WHERE "companyId" = source_id;
  IF n <> 5 THEN RAISE EXCEPTION 'Expected 5 source activities, found %; stop.', n; END IF;
  SELECT count(*) INTO n FROM meetings WHERE "companyId" = source_id;
  IF n <> 1 THEN RAISE EXCEPTION 'Unexpected other source meetings (%); no additional meeting deletion is approved.', n; END IF;
  SELECT count(*) INTO n FROM opportunities WHERE "companyId" = source_id;
  IF n <> 1 THEN RAISE EXCEPTION 'Unexpected other source opportunities (%); no additional opportunity deletion is approved.', n; END IF;

  -- Preserve the selected meeting's participants and opportunity's contact by
  -- linking EXISTING people of the retained company. Never copy a source person.
  -- Normally require a unique equal national code. The sole no-code exception
  -- is the exact pair explicitly confirmed by the operator after dry-run review.
  FOR p IN
    SELECT person.* FROM people person WHERE person."companyId" = source_id AND (
      EXISTS (SELECT 1 FROM meeting_attendees ma WHERE ma."meetingId" = meeting_id AND ma."personId" = person.id)
      OR person.id = opportunity_row->>'primaryContactId'
    ) ORDER BY person.id
  LOOP
    normalized_code := NULLIF(btrim(translate(p."nationalCode", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '');
    identity_policy := 'unique_equal_national_code';
    IF p.id = '0343abce-0951-468d-869b-927f5110d40a' THEN
      IF normalized_code IS NOT NULL OR btrim(p."fullName") IS DISTINCT FROM 'آقای متولی حقی' THEN
        RAISE EXCEPTION 'Explicitly reviewed no-code source person changed; stop for identity review.';
      END IF;
      SELECT count(*), min(id) INTO matches, counterpart FROM people
      WHERE id = '64dcf655-bafb-419f-82b5-86710a52f2b9' AND "companyId" = target_id AND btrim("fullName") = 'آقای متولی حقی';
      IF matches <> 1 THEN RAISE EXCEPTION 'Explicitly approved target person is missing, renamed or no longer belongs to the retained company.'; END IF;
      identity_policy := 'explicit_operator_approved_person_pair';
      RAISE NOTICE 'APPROVED IDENTITY OVERRIDE % -> %', p.id, counterpart;
    ELSE
      IF normalized_code IS NULL THEN RAISE EXCEPTION 'Selected record references source person % without a national code; review participant/contact identity before deleting.', p.id; END IF;
      SELECT count(*), min(id) INTO matches, counterpart FROM people
      WHERE "companyId" = target_id AND NULLIF(btrim(translate("nationalCode", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '') = normalized_code;
      IF matches <> 1 THEN RAISE EXCEPTION 'Cannot preserve selected record contact %: expected one existing target person with matching national code, found %.', p.id, matches; END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM meeting_attendees WHERE "meetingId" = meeting_id AND "personId" = p.id) THEN
      PERFORM pg_temp.reviewed_audit('meeting', meeting_id, 'maintenance.reviewed_company.attendee_relinked',
        (SELECT to_jsonb(ma) FROM meeting_attendees ma WHERE ma."meetingId" = meeting_id AND ma."personId" = p.id),
        jsonb_build_object('oldPersonId', p.id, 'existingTargetPersonId', counterpart, 'identityPolicy', identity_policy));
      IF EXISTS (SELECT 1 FROM meeting_attendees WHERE "meetingId" = meeting_id AND "personId" = counterpart) THEN
        DELETE FROM meeting_attendees WHERE "meetingId" = meeting_id AND "personId" = p.id;
      ELSE
        UPDATE meeting_attendees SET "personId" = counterpart WHERE "meetingId" = meeting_id AND "personId" = p.id;
      END IF;
      remapped_attendees := remapped_attendees + 1;
      RAISE NOTICE 'PRESERVE SELECTED MEETING ATTENDEE % -> existing target person %', p.id, counterpart;
    END IF;
    IF p.id = opportunity_row->>'primaryContactId' THEN
      PERFORM pg_temp.reviewed_audit('opportunity', opportunity_id, 'maintenance.reviewed_company.opportunity_contact_relinked',
        jsonb_build_object('primaryContactId', p.id),
        jsonb_build_object('oldPersonId', p.id, 'existingTargetPersonId', counterpart, 'identityPolicy', identity_policy));
      UPDATE opportunities SET "primaryContactId" = counterpart WHERE id = opportunity_id AND "primaryContactId" = p.id;
      RAISE NOTICE 'PRESERVE SELECTED OPPORTUNITY CONTACT % -> existing target person %', p.id, counterpart;
    END IF;
  END LOOP;

  UPDATE opportunities SET "companyId" = target_id, "updatedAt" = now()
  WHERE id = opportunity_id AND "companyId" = source_id AND "organizationId" = org_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'Opportunity move count mismatch.'; END IF;
  PERFORM pg_temp.reviewed_audit('opportunity', opportunity_id, 'maintenance.reviewed_company.opportunity_moved', opportunity_row,
    jsonb_build_object('sourceCompanyId', source_id, 'targetCompanyId', target_id, 'after', (SELECT to_jsonb(o) FROM opportunities o WHERE o.id = opportunity_id)));
  UPDATE meetings SET "companyId" = target_id, "updatedAt" = now()
  WHERE id = meeting_id AND "companyId" = source_id AND "organizationId" = org_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'Meeting move count mismatch.'; END IF;
  IF meeting_row->>'opportunityId' IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM opportunities WHERE id = meeting_row->>'opportunityId' AND "companyId" = target_id AND "organizationId" = org_id
  ) THEN RAISE EXCEPTION 'Selected meeting opportunity would belong to a different company; stop.'; END IF;
  PERFORM pg_temp.reviewed_audit('meeting', meeting_id, 'maintenance.reviewed_company.meeting_moved', meeting_row,
    jsonb_build_object('sourceCompanyId', source_id, 'targetCompanyId', target_id, 'after', (SELECT to_jsonb(m) FROM meetings m WHERE m.id = meeting_id)));
  IF EXISTS (SELECT 1 FROM meeting_attendees ma JOIN people person ON person.id = ma."personId" WHERE ma."meetingId" = meeting_id AND person."companyId" <> target_id) THEN
    RAISE EXCEPTION 'Selected meeting still has an attendee outside the retained company; review required.';
  END IF;
  IF EXISTS (SELECT 1 FROM opportunities o JOIN people person ON person.id = o."primaryContactId" WHERE o.id = opportunity_id AND person."companyId" <> target_id) THEN
    RAISE EXCEPTION 'Selected opportunity still has a contact outside the retained company; review required.';
  END IF;

  FOR activity_row IN SELECT * FROM activities WHERE "companyId" = source_id ORDER BY id LOOP
    PERFORM pg_temp.assert_no_fk('activities'::regclass, activity_row.id);
    PERFORM pg_temp.assert_no_generic_refs(activity_row.id, 'ACTIVITY');
    PERFORM pg_temp.reviewed_audit('activity', activity_row.id, 'maintenance.reviewed_company.activity_deleted', to_jsonb(activity_row), jsonb_build_object('sourceCompanyId', source_id));
    DELETE FROM activities WHERE id = activity_row.id AND "companyId" = source_id;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> 1 THEN RAISE EXCEPTION 'Activity deletion count mismatch.'; END IF;
    deleted_activities := deleted_activities + 1;
  END LOOP;
  FOR p IN SELECT * FROM people WHERE "companyId" = source_id ORDER BY id LOOP
    PERFORM pg_temp.assert_no_fk('people'::regclass, p.id);
    PERFORM pg_temp.assert_no_generic_refs(p.id, 'PERSON');
    PERFORM pg_temp.reviewed_audit('person', p.id, 'maintenance.reviewed_company.person_deleted', to_jsonb(p), jsonb_build_object('sourceCompanyId', source_id, 'policy', 'all_source_people_explicitly_approved'));
    DELETE FROM people WHERE id = p.id AND "companyId" = source_id;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> 1 THEN RAISE EXCEPTION 'Person deletion count mismatch.'; END IF;
    deleted_people := deleted_people + 1;
  END LOOP;

  -- A retained record's company-bearing dependencies must not silently remain
  -- tied to the source or a third company. Do not move unrelated records.
  FOR fk IN
    SELECT DISTINCT c.conrelid::regclass AS table_name, a.attname AS column_name,
      CASE c.confrelid WHEN 'meetings'::regclass THEN meeting_id ELSE opportunity_id END AS retained_id
    FROM pg_constraint c
    CROSS JOIN LATERAL unnest(c.conkey, c.confkey) AS k(source_number, target_number)
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.source_number
    JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = k.target_number
    WHERE c.contype = 'f' AND c.confrelid IN ('meetings'::regclass, 'opportunities'::regclass) AND b.attname = 'id'
  LOOP
    EXECUTE format('SELECT count(*) FROM %s r WHERE r.%I = $1 AND ((to_jsonb(r)->>''companyId'' IS NOT NULL AND to_jsonb(r)->>''companyId'' <> $2) OR (to_jsonb(r)->>''organizationId'' IS NOT NULL AND to_jsonb(r)->>''organizationId'' <> $3))', fk.table_name, fk.column_name)
      INTO n USING fk.retained_id, target_id, org_id;
    IF n > 0 THEN RAISE EXCEPTION 'Retained record has inconsistent company/tenant dependencies in %.%; manual review required.', fk.table_name, fk.column_name; END IF;
  END LOOP;

  PERFORM pg_temp.assert_no_fk('companies'::regclass, source_id);
  PERFORM pg_temp.assert_no_generic_refs(source_id, 'COMPANY');
  PERFORM pg_temp.reviewed_audit('company', source_id, 'maintenance.reviewed_duplicate_company.deleted', source_row,
    jsonb_build_object('survivingCompanyId', target_id, 'sourceLeadCode', source_row->>'leadCode', 'meetingId', meeting_id, 'opportunityId', opportunity_id));
  DELETE FROM companies WHERE id = source_id AND "organizationId" = org_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 OR deleted_people <> 14 OR deleted_activities <> 5 THEN RAISE EXCEPTION 'Final cleanup counts differ from the approved plan.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM meetings WHERE id = meeting_id AND "companyId" = target_id AND "organizationId" = org_id)
     OR NOT EXISTS (SELECT 1 FROM opportunities WHERE id = opportunity_id AND "companyId" = target_id AND "organizationId" = org_id) THEN
    RAISE EXCEPTION 'Retained meeting/opportunity verification failed.';
  END IF;
  RAISE NOTICE 'SIMULATED RESULT companies_deleted=1 people_deleted=% activities_deleted=% meetings_moved=1 opportunities_moved=1 attendees_relinked=%', deleted_people, deleted_activities, remapped_attendees;
END $$;

\if :apply
  COMMIT;
  \echo 'APPLIED. Khorasan cleanup committed. Run duplicate preflight; the Sarafi pair remains unresolved.'
\else
  ROLLBACK;
  \echo 'DRY RUN ROLLED BACK. Nothing persisted. Review all participant/contact mappings before explicit apply.'
\endif
