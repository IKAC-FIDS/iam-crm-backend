-- Read-only preflight. Use an admin/migration connection that can see all tenants.
SELECT "organizationId",
       btrim(translate("nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')) AS national_id,
       count(*) AS duplicate_count, array_agg("id") AS company_ids
FROM "companies"
WHERE NULLIF(btrim(translate("nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '') IS NOT NULL
GROUP BY "organizationId", btrim(translate("nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789'))
HAVING count(*) > 1;
