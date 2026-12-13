-- psql -v organization_id=... -f tools/sql/company-name-candidates.sql
-- Candidate groups only. A matching name is never proof of identity.
BEGIN READ ONLY;
WITH scoped AS (
  SELECT id, "legalName",
         nullif(btrim(translate("nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '') AS nid,
         trim(regexp_replace(lower(translate("legalName", 'يكیىآأإ‌ـ', 'یکییااا ')),
                             '[[:space:][:punct:]،]+', ' ', 'g')) AS name
  FROM companies
  WHERE "organizationId" = :'organization_id' AND "archivedAt" IS NULL
), keys AS (
  SELECT *, replace(regexp_replace(regexp_replace(name, '^شرکت ', ''),
                    ' (سهامی خاص|سهامی عام|با مسئولیت محدود)$', ''), ' ', '') AS name_key
  FROM scoped
)
SELECT name_key, count(*) AS records,
       CASE WHEN count(DISTINCT nid) > 1 THEN 'CONFLICTING_IDS'
            WHEN count(nid) < count(*) THEN 'MISSING_ID'
            ELSE 'MATCHING_IDS' END AS review,
       jsonb_agg(jsonb_build_object('id', id, 'name', "legalName", 'nationalId', nid) ORDER BY id) AS candidates
FROM keys
WHERE name_key <> ''
GROUP BY name_key HAVING count(*) > 1
ORDER BY records DESC, name_key;
ROLLBACK;
