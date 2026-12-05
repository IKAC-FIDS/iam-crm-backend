# Reviewed archived duplicates cleanup

Only two approved archived sources are eligible:

- `a8288009-5773-4b1b-a2a8-1bf411710b59` -> retain `facbe413-8d73-41f4-bf84-de5fe6f9b31f` (Parcham Bar).
- `6fc510c5-df62-4ab1-81e3-9e6e73ae2ca6` -> retain `29f0a7e3-1d69-459c-b715-396fb65e84b5` (active Tehran insurance record).

Organization is fixed to `00000000-0000-4000-8000-000000000001`. No active duplicate company is removed. Surviving company fields, owner, logos and contact details are not overwritten. Source snapshots and surviving-ID mappings are written to audit logs in the same transaction. Media objects are not deleted.

User policy: remove source people with exactly the same trimmed name in the surviving company; move other source people. There is no fuzzy name matching. Multiple matches, conflicting nonempty national codes, code collisions, or any person FK children stop the operation. This intentionally does not cascade-delete contact details, history, meetings or activities. It does not automatically rewire dependent data; such cases need a separate reviewed plan.

The script discovers all declared company FKs and refuses deletion unless none remain after processing people. It also checks generic `entityType/entityId` references for COMPANY/PERSON. Audit and notification history is preserved and excluded from that generic guard; historical IDs can be resolved using the audit mapping. Arbitrary JSON, alternate column names and external references are not exhaustively discoverable: review integrations before apply.

Default invocation executes within a transaction and **ROLLS BACK**, including audit entries. It is not read-only: it acquires locks and simulates writes, so run on a restored backup first where possible and during a quiet window. Requires a superuser/BYPASSRLS connection. Changed/missing records abort. Re-running after successful deletion aborts safely because the reviewed source no longer exists.

```bash
docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < tools/sql/remove-reviewed-archived-companies.sql
```

For eventual apply: take and verify a restorable PostgreSQL backup, pause API/background/external writers, review a successful simulation, then explicitly pass `-v apply=true` to psql using the same script. Resume the existing API container afterward; do NOT build/up the new API image yet: three active duplicate groups still block the pending unique-ID migration. On any failure ON_ERROR_STOP closes the session and rolls the entire transaction back; do not disable guards or manually continue it.

Source checks only have been performed by the coding agent. SQL simulation/apply and real database rollback behavior have not been executed here. The earlier report predicts 2 company deletions, 3 duplicate-person deletions and 0 person transfers, but live guards determine the actual result.
