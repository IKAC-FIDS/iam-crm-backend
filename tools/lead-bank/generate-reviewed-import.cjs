const fs = require('node:fs');
const { createHash } = require('node:crypto');

const approved = Object.freeze({
  organizationId: '00000000-0000-4000-8000-000000000001',
  sourceHash: 'e1640b4a8c72a29de96ee60e68cbb2dceacd02f9bbc1781c18a6072ace330f79',
  entryHash: '570512aa6ff892a039ab99953146b909def0a46212c141d0f4fd6ebe0160d418',
  rows: 977,
  fallbackRows: 124,
});
const hash = text => createHash('sha256').update(text).digest('hex');

function validateApprovedPlan(plan) {
  if (plan.schemaVersion !== 1 || plan.organizationId !== approved.organizationId
      || plan.sourceHash !== approved.sourceHash || !Array.isArray(plan.entries)
      || plan.entries.length !== approved.rows || hash(JSON.stringify(plan.entries)) !== approved.entryHash) {
    throw new Error('Plan differs from the exact operator-approved 977-row dataset/mapping. Stop for fresh review.');
  }
  if (plan.entries.filter(row => row.mappingNeedsReview).length !== approved.fallbackRows) throw new Error('Approved fallback count changed');
  if ([51, 273, 724, 757].some(sourceRow => plan.entries.some(row => row.sourceRow === sourceRow))) throw new Error('Explicitly excluded row reappeared');
  if (!plan.entries.some(row => row.sourceRow === 934 && row.legalName === 'شرکت داروسازی ثامن')) throw new Error('Required retained Thamen row is missing');
  if (new Set(plan.entries.map(row => row.importKey)).size !== approved.rows) throw new Error('Duplicate import keys');
  const ids = plan.entries.map(row => row.nationalId).filter(Boolean);
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate nonempty national IDs');
}

// Rendering is separate for synthetic source/security tests. The CLI always
// validates the pinned manifest before using this renderer. No database access.
function renderSql(entries, manifest) {
  const payload = JSON.stringify(entries);
  const encoded = Buffer.from(payload, 'utf8').toString('base64');
  const payloadHash = hash(payload);
  return `\\set ON_ERROR_STOP on
\\if :{?apply}
\\else
  \\set apply false
\\endif

-- PRIVATE reviewed lead-list import. Never commit this generated data file.
-- Source SHA256: ${manifest.sourceHash}
-- Entry SHA256: ${payloadHash}
-- Approved rows: ${manifest.rows}; approved fallback mappings: ${manifest.fallbackRows}
-- Default is WRITE simulation then ROLLBACK. No companies/opportunities created.
-- APPLY requires a fresh verified backup, reviewed simulation and paused writers.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'Superuser/BYPASSRLS required; never run through the application runtime role.';
  END IF;
  IF to_regclass('public.lead_bank_entries') IS NULL THEN
    RAISE EXCEPTION 'Lead-bank migration is not deployed. Stop; do not create the table manually.';
  END IF;
END $$;

-- Lock all company writers only during this short transaction so duplicate
-- preflight cannot race a concurrent sales-company create/update.
LOCK TABLE public.companies, public.industries IN SHARE MODE;
LOCK TABLE public.lead_bank_entries IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE reviewed_lead_payload (payload text NOT NULL) ON COMMIT DROP;
INSERT INTO reviewed_lead_payload VALUES (convert_from(decode('${encoded}', 'base64'), 'UTF8'));

DO $$
BEGIN
  IF (SELECT encode(sha256(convert_to(payload, 'UTF8')), 'hex') FROM reviewed_lead_payload) <> '${payloadHash}' THEN
    RAISE EXCEPTION 'Import payload checksum mismatch.';
  END IF;
END $$;

CREATE TEMP TABLE reviewed_lead_stage ON COMMIT DROP AS
SELECT gen_random_uuid()::text AS "newId", row.*
FROM reviewed_lead_payload p CROSS JOIN LATERAL jsonb_to_recordset(p.payload::jsonb) AS row(
  "legalName" text, "normalizedName" text, "nationalId" text,
  "industryId" text, "industryName" text, "originalActivityGroup" text,
  "sourceSubtype" text, "sourceBank" text, "sourceParent" text,
  "sourceRow" integer, "importKey" text, "mappingReason" text, "mappingNeedsReview" boolean
);
CREATE TEMP TABLE reviewed_lead_inserted (id text PRIMARY KEY) ON COMMIT DROP;

-- Conservative exact name normalization for fresh duplicate detection only.
-- Name matches stop for review; they never merge/delete any company or lead.
CREATE FUNCTION pg_temp.reviewed_lead_name(value text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(
    regexp_replace(lower(translate(coalesce(value, ''), 'يك', 'یک')), '[[:space:][:punct:]‌‍‎‏]+', '', 'g'),
    '^شرکت', '');
$$;

DO $$
DECLARE
  org_id constant text := '${manifest.organizationId}';
  source_hash constant text := '${manifest.sourceHash}';
  payload_hash constant text := '${payloadHash}';
  expected_rows constant integer := ${manifest.rows};
  expected_fallbacks constant integer := ${manifest.fallbackRows};
  n bigint; imported integer; already_imported integer; audit_count integer;
  companies_before bigint; opportunities_before bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM organizations WHERE id = org_id) THEN RAISE EXCEPTION 'Approved organization is missing.'; END IF;
  SELECT count(*) INTO n FROM reviewed_lead_stage;
  IF n <> expected_rows THEN RAISE EXCEPTION 'Expected % rows, found %.', expected_rows, n; END IF;
  IF EXISTS (SELECT 1 FROM reviewed_lead_stage WHERE "sourceRow" IN (51, 273, 724, 757))
     OR NOT EXISTS (SELECT 1 FROM reviewed_lead_stage WHERE "sourceRow" = 934 AND "legalName" = 'شرکت داروسازی ثامن') THEN
    RAISE EXCEPTION 'Explicit exclusions/retention do not match approved scope.';
  END IF;
  IF EXISTS (SELECT 1 FROM reviewed_lead_stage WHERE NULLIF(btrim("legalName"), '') IS NULL
      OR length("legalName") > 300 OR NULLIF(btrim("normalizedName"), '') IS NULL
      OR "industryId" IS NULL OR "sourceRow" IS NULL OR "sourceRow" < 1
      OR "importKey" IS DISTINCT FROM 'lead-list:' || source_hash || ':' || "sourceRow"::text
      OR ("nationalId" IS NOT NULL AND "nationalId" !~ '^[0-9]{11}$')) THEN
    RAISE EXCEPTION 'Invalid staged fields/provenance.';
  END IF;
  IF EXISTS (SELECT 1 FROM reviewed_lead_stage GROUP BY "importKey" HAVING count(*) > 1)
     OR EXISTS (SELECT 1 FROM reviewed_lead_stage WHERE "nationalId" IS NOT NULL GROUP BY "nationalId" HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Duplicate import key or national ID in approved input.';
  END IF;
  SELECT count(*) INTO n FROM reviewed_lead_stage WHERE "mappingNeedsReview";
  IF n <> expected_fallbacks THEN RAISE EXCEPTION 'Approved fallback mapping count changed.'; END IF;
  IF EXISTS (SELECT 1 FROM reviewed_lead_stage s LEFT JOIN industries i ON i.id = s."industryId"
    WHERE i.id IS NULL OR i.name IS DISTINCT FROM s."industryName") THEN
    RAISE EXCEPTION 'Industry catalogue changed: reviewed ID/name no longer matches. Refresh mapping.';
  END IF;

  -- Existing keys must have the original import audit. Preserve all later
  -- edits/conversions. A deleted imported record is NOT silently resurrected.
  IF EXISTS (
    SELECT 1 FROM reviewed_lead_stage s JOIN lead_bank_entries b ON b."organizationId" = org_id AND b."importKey" = s."importKey"
    WHERE NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a."organizationId" = org_id AND a."entityId" = b.id
      AND a.action = 'lead_bank.imported' AND a.metadata->>'importKey' = s."importKey" AND a.metadata->>'payloadHash' = payload_hash)
  ) THEN RAISE EXCEPTION 'Existing import key has no matching import provenance; stop.'; END IF;
  IF EXISTS (
    SELECT 1 FROM reviewed_lead_stage s WHERE NOT EXISTS (SELECT 1 FROM lead_bank_entries b WHERE b."organizationId" = org_id AND b."importKey" = s."importKey")
    AND EXISTS (SELECT 1 FROM audit_logs a WHERE a."organizationId" = org_id AND a.action = 'lead_bank.imported' AND a.metadata->>'importKey' = s."importKey")
  ) THEN RAISE EXCEPTION 'A previously imported record was deleted; refusing automatic recreation.'; END IF;

  -- Validate only new rows. Replays of converted rows do not conflict with
  -- the sales company intentionally created from those same imported leads.
  IF EXISTS (
    SELECT 1 FROM reviewed_lead_stage s JOIN companies c ON c."organizationId" = org_id
      AND ((s."nationalId" IS NOT NULL AND NULLIF(btrim(translate(c."nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '') = s."nationalId")
        OR (pg_temp.reviewed_lead_name(c."legalName") <> '' AND pg_temp.reviewed_lead_name(c."legalName") = pg_temp.reviewed_lead_name(s."legalName")))
    WHERE NOT EXISTS (SELECT 1 FROM lead_bank_entries b WHERE b."organizationId" = org_id AND b."importKey" = s."importKey")
  ) THEN RAISE EXCEPTION 'A new import row now matches an existing active/archived company; refresh duplicate inventory.'; END IF;
  IF EXISTS (
    SELECT 1 FROM reviewed_lead_stage s JOIN lead_bank_entries b ON b."organizationId" = org_id
      AND ((s."nationalId" IS NOT NULL AND b."nationalId" = s."nationalId")
        OR pg_temp.reviewed_lead_name(b."legalName") = pg_temp.reviewed_lead_name(s."legalName"))
    WHERE NOT EXISTS (SELECT 1 FROM reviewed_lead_stage own WHERE own."importKey" = b."importKey")
  ) THEN RAISE EXCEPTION 'An input row matches another bank entry outside this batch; review required.'; END IF;

  SELECT count(*) INTO companies_before FROM companies WHERE "organizationId" = org_id;
  SELECT count(*) INTO opportunities_before FROM opportunities WHERE "organizationId" = org_id;
  SELECT count(*) INTO already_imported FROM reviewed_lead_stage s JOIN lead_bank_entries b ON b."organizationId" = org_id AND b."importKey" = s."importKey";

  WITH inserted AS (
    INSERT INTO lead_bank_entries (id, "organizationId", "legalName", "normalizedName", "nationalId", "industryId",
      "originalActivityGroup", "importKey", "sourceRow", status, revision, "createdAt", "updatedAt")
    SELECT s."newId", org_id, s."legalName", s."normalizedName", s."nationalId", s."industryId",
      s."originalActivityGroup", s."importKey", s."sourceRow", 'READY', 1, now(), now()
    FROM reviewed_lead_stage s WHERE NOT EXISTS (SELECT 1 FROM lead_bank_entries b WHERE b."organizationId" = org_id AND b."importKey" = s."importKey")
    RETURNING id
  ) INSERT INTO reviewed_lead_inserted SELECT id FROM inserted;
  GET DIAGNOSTICS imported = ROW_COUNT;

  INSERT INTO audit_logs (id, "organizationId", "entityType", "entityId", action, "after", metadata, scope, "actorType", source, result, "createdAt")
  SELECT gen_random_uuid()::text, org_id, 'lead-bank', b.id, 'lead_bank.imported', to_jsonb(b),
    jsonb_build_object('maintenancePlan', 'reviewed-lead-bank-977', 'sourceHash', source_hash, 'payloadHash', payload_hash,
      'importKey', s."importKey", 'sourceRow', s."sourceRow", 'sourceBank', s."sourceBank", 'sourceParent', s."sourceParent",
      'sourceSubtype', s."sourceSubtype", 'mappingReason', s."mappingReason", 'fallbackMappingApproved', s."mappingNeedsReview"),
    'TENANT', 'SYSTEM', 'SYSTEM', 'SUCCESS', now()
  FROM reviewed_lead_inserted inserted JOIN lead_bank_entries b ON b.id = inserted.id
  JOIN reviewed_lead_stage s ON s."importKey" = b."importKey";
  GET DIAGNOSTICS audit_count = ROW_COUNT;
  IF imported + already_imported <> expected_rows OR audit_count <> imported THEN RAISE EXCEPTION 'Import/audit totals mismatch.'; END IF;
  SELECT count(*) INTO n FROM lead_bank_entries b JOIN reviewed_lead_stage s ON s."importKey" = b."importKey" WHERE b."organizationId" = org_id;
  IF n <> expected_rows THEN RAISE EXCEPTION 'Final batch count mismatch.'; END IF;
  IF EXISTS (SELECT 1 FROM lead_bank_entries b JOIN reviewed_lead_inserted inserted ON inserted.id = b.id
    WHERE b.status <> 'READY' OR b."companyId" IS NOT NULL OR b."convertedAt" IS NOT NULL OR b."convertedById" IS NOT NULL) THEN
    RAISE EXCEPTION 'New lead unexpectedly entered sales.';
  END IF;
  IF (SELECT count(*) FROM companies WHERE "organizationId" = org_id) <> companies_before
    OR (SELECT count(*) FROM opportunities WHERE "organizationId" = org_id) <> opportunities_before THEN
    RAISE EXCEPTION 'Sales inventory unexpectedly changed; rollback required.';
  END IF;
  RAISE NOTICE 'IMPORT RESULT staged=% inserted=% already_imported=% audits_created=% companies_created=0 opportunities_created=0', expected_rows, imported, already_imported, audit_count;
END $$;

\\if :apply
  COMMIT;
  \\echo 'APPLIED. Reviewed lead-bank import committed. No companies/opportunities created.'
\\else
  ROLLBACK;
  \\echo 'DRY RUN ROLLED BACK. Nothing persisted. Review counts before explicit apply=true.'
\\endif
`;
}

function generate(plan) {
  validateApprovedPlan(plan);
  return renderSql(plan.entries, approved);
}

function main() {
  const [input, output, confirmation] = process.argv.slice(2);
  if (!input || !output || confirmation !== '--approved-mappings') throw new Error('Usage: node tools/lead-bank/generate-reviewed-import.cjs PRIVATE_PLAN.json NEW_PRIVATE_OUTPUT.sql --approved-mappings');
  const plan = JSON.parse(fs.readFileSync(input, 'utf8'));
  const sql = generate(plan);
  fs.writeFileSync(output, sql, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ output, rows: approved.rows, sourceHash: approved.sourceHash, sqlHash: hash(sql), bytes: Buffer.byteLength(sql) }, null, 2));
  console.log('SQL generated offline only. Migration must exist first; default execution ends in ROLLBACK. Keep private data outside Git.');
}
if (require.main === module) { try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; } }
module.exports = { approved, validateApprovedPlan, renderSql, generate };
