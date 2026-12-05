# Reviewed archived duplicates cleanup

Only the following three explicit sources are eligible (the legacy filename is retained):

- `a8288009-5773-4b1b-a2a8-1bf411710b59` -> retain `facbe413-8d73-41f4-bf84-de5fe6f9b31f` (Parcham Bar).
- `6fc510c5-df62-4ab1-81e3-9e6e73ae2ca6` -> retain `29f0a7e3-1d69-459c-b715-396fb65e84b5` (active Tehran insurance record).
- Later operator override: `b027e3f9-c64f-455b-ab86-5491828577d2` -> retain `44d79513-74e1-4c2b-a6bc-efbb73d78541` (Postbank, national ID `14006009520`). Only this exact active pair is an exception to the archive rule: the source must have no `logoObjectKey`, the survivor must have one, and both must remain active. Changed conditions abort.

Organization is fixed to `00000000-0000-4000-8000-000000000001`. No other active duplicate company is removed. Postbank's surviving record and its owner/logo are retained unchanged, reversing the earlier oldest-company proposal. Surviving company fields and contact details are not overwritten. Source snapshots and surviving-ID mappings are written to audit logs in the same transaction. Media objects are not deleted.

Latest explicit operator approval supersedes the earlier name-match/transfer policy: delete ALL people attached to the three source companies, regardless of name or national code. No people are moved, matched or modified in the surviving companies. Expected source person counts are exactly 3 (archived Parcham Bar), 0 (archived insurance), and 15 (no-logo Postbank): 18 total. A changed count aborts the transaction. Any person FK children stop the operation: contact details, history, tasks, meetings and activities are not implicitly cascade-deleted. Such dependencies need a separate reviewed plan.

The script discovers all declared company FKs and refuses deletion unless none remain after processing people. It also checks generic `entityType/entityId` references for COMPANY/PERSON. Audit and notification history is preserved and excluded from that generic guard; historical IDs can be resolved using the audit mapping. Arbitrary JSON, alternate column names and external references are not exhaustively discoverable: review integrations before apply.

Default invocation executes within a transaction and **ROLLS BACK**, including audit entries. It is not read-only: it acquires locks and simulates writes, so run on a restored backup first where possible and during a quiet window. Requires a superuser/BYPASSRLS connection. Changed/missing records abort. Re-running after successful deletion aborts safely because the reviewed source no longer exists.

```bash
docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < tools/sql/remove-reviewed-archived-companies.sql
```

For eventual apply: take and verify a restorable PostgreSQL backup, pause API/background/external writers, review a successful simulation, then explicitly pass `-v apply=true` to psql using the same script. Resume the existing API container afterward; do NOT build/up the new API image yet: two other active duplicate groups would still block the pending unique-ID migration after successful cleanup. On any failure ON_ERROR_STOP closes the session and rolls the entire transaction back; do not disable guards or manually continue it.

Source checks only have been performed by the coding agent. SQL simulation/apply and real database rollback behavior have not been executed here. The expected successful simulation is `companies_deleted=3 people_deleted=18 people_transferred=0`, followed by ROLLBACK unless explicitly applying. Person/company snapshots are retained in transactional audit entries; they are not a substitute for a full verified backup.
