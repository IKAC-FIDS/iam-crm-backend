# Company national ID uniqueness

Scope: one national ID per organization, including archived companies. Different organizations can hold the same legal entity without leaking its existence across tenants. Legacy NULL/blank national IDs remain nullable; new API creates still require 11 digits. Persian/Arabic digits are canonicalized, preserving leading zeros. Updates with an unchanged ID are allowed.

Back up PostgreSQL before release. Migration `20261205090000_company_national_id_unique` is not applied by this change. Regenerate Prisma Client in the approved build pipeline. The migration locks company writes, checks normalized duplicates before changing data, and fails without deleting/merging companies if duplicates exist. The unique index is authoritative for concurrent writes; a trigger canonicalizes imports/direct writes too.

Run this read-only preflight on the migration/admin database connection before restarting the API (application RLS may hide other organizations):

```sql
SELECT "organizationId",
       btrim(translate("nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')) AS national_id,
       count(*) AS count, array_agg("id") AS company_ids
FROM "companies"
WHERE NULLIF(btrim(translate("nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')), '') IS NOT NULL
GROUP BY "organizationId", btrim(translate("nationalId", '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789'))
HAVING count(*) > 1;
```

If rows exist, stop release and review the linked companies and records. Archiving alone does not remove a duplicate. Do not invent replacement national IDs or delete related records automatically. If migration deployment already failed, an operator must inspect transaction rollback and resolve the failed Prisma migration state before retrying. Do not restart the currently working API until the conflict is resolved.

Validation here is bounded: targeted source/lint/policy tests only. PostgreSQL migration execution and concurrent database writes are release checks, not verified here.
