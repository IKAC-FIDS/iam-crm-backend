# Reviewed Khorasan duplicate cleanup

Explicitly approved scope (organization `00000000-0000-4000-8000-000000000001`):

- Retain company `f8b646b7-1042-4000-887d-5276cfd091ea`, unchanged.
- Move meeting `2ba657c2-4780-4752-900f-cec2221b0a76` to that company; keep its ID, contents and assignments.
- Move opportunity `eaba9280-3966-4f96-8cc7-ef6e721cffe5` to that company; keep its ID, owner, stage, financial records and history.
- Delete source company `e7e785c9-0b59-4c31-977b-9c3b9cfb1c17`, its 14 people and 5 activities. No other company, meeting or opportunity is eligible.

The script requires both companies to be active, share reviewed national ID `10380072865`, and belong to the approved organization. Both selected records must still belong to the source company, which must have exactly one meeting, one opportunity, 14 people and 5 activities. Changed conditions abort the entire transaction.

If the kept meeting has attendees or the kept opportunity has a primary contact among the source people being deleted, the script can normally relink them to an EXISTING person in the retained company only when a nonempty normalized national code matches uniquely. After the first simulation failed, the operator explicitly confirmed one exception: source person `0343abce-0951-468d-869b-927f5110d40a` and target person `64dcf655-bafb-419f-82b5-86710a52f2b9` (both named `آقای متولی حقی`) are the same person. Only this fixed pair may bypass the missing source national code; both company memberships and exact trimmed names are checked, and a newly populated source national code aborts for review. The exception is recorded as `explicit_operator_approved_person_pair` in audit metadata. It does not enable name-only matching for other people.

No person is transferred or created. Missing/ambiguous matches stop the simulation. Review printed attendee mappings before apply. Duplicate attendance of the same target person is collapsed only within the selected meeting, with the original association saved in audit. Owner/assignee user IDs and other meeting records are untouched.

All deletions are explicit and logged with snapshots. Person/activity child FKs or generic entity references cause an abort, not cascade deletion or silent SET NULL. After moving the selected records, their remaining company-bearing and tenant-bearing dependencies are validated; unrelated records are never automatically moved. The source company must have zero declared FK references and no active generic references before deletion. Audit/notification history is preserved and historical source IDs have an audit mapping. Arbitrary JSON, alternate reference column names and external integrations still require operator review. Media objects are not deleted. Direct SQL does not trigger application notifications or refresh already-open browser caches.

`tools/sql/cleanup-reviewed-khorasan-company.sql` is a WRITE simulation with ROLLBACK by default, not a read-only query. It acquires table/row locks; prefer a restored backup for the first run, otherwise a quiet maintenance window. Session-only helper functions and the temporary table do not alter permanent application schema. It requires a superuser/BYPASSRLS connection. No SQL execution or real database test was performed by the coding agent.

Simulation:

```bash
docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < tools/sql/cleanup-reviewed-khorasan-company.sql
```

Expected summary: `companies_deleted=1 people_deleted=14 activities_deleted=5 meetings_moved=1 opportunities_moved=1`, optionally with participant relinks, then `ROLLBACK`. Any error means no commit and needs review; do not disable guards. Confirm both moved-record IDs and participant mappings before apply.

Eventual apply requires a new verified backup after the previous cleanup, all API/background/external writers paused, a reviewed successful simulation, and explicit `-v apply=true`. Resume the existing API container afterward; do not rebuild/up the new API image while the remaining Sarafi duplicate still blocks the pending national-ID uniqueness migration. Re-running after a successful cleanup aborts safely because the reviewed source no longer exists.
