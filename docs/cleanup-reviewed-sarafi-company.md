# Reviewed Sarafi duplicate cleanup

Explicitly approved: retain older company `8f808d11-c0f9-40a7-84aa-d7e72b31bd74`; delete newer company `27a0914f-9565-4cfd-88f8-c785d3d79ea7` and all five of its people, WITHOUT transfers. Both companies are active, named صرافی فراز اعتماد, with national ID `10320311482` in organization `00000000-0000-4000-8000-000000000001`.

The separate script `tools/sql/cleanup-reviewed-sarafi-company.sql` checks fixed IDs, tenant, active state, normalized national IDs, five source people and five retained people. It locks companies/people, saves audit snapshots for the six deleted records, and verifies that the surviving company and its people remain unchanged. Owners are not reassigned or merged. Unexpected declared foreign keys (including CASCADE/SET NULL) and generic `entityId`/`entityType` references block deletion. Audit and notification history is retained. Arbitrary JSON, alternate reference columns and external integrations are not exhaustively discoverable and need operator review. Media objects are not deleted.

This is a WRITE simulation, not a read-only report. It defaults to ROLLBACK and requires superuser/BYPASSRLS. Prefer a restored backup or a quiet maintenance window. No agent database execution or real restore test has been performed. Source regression tests do not certify PostgreSQL execution.

Server simulation:

```bash
docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < tools/sql/cleanup-reviewed-sarafi-company.sql
```

Review every printed person ID. Expected summary: `companies_deleted=1 people_deleted=5 people_transferred=0 survivor_unchanged=true`, then `ROLLBACK`. On any error, do not disable safeguards.

Apply only after successful reviewed simulation, a fresh verified backup, and pausing API/background/external writers. Explicitly passing `-v apply=true` commits the same transaction. Resume the existing API afterward; do not rebuild/deploy the pending uniqueness migration until duplicate preflight returns zero rows. The completed cleanup is not reusable: rerunning fails on the missing source. Do not rerun the previous archived-company or Khorasan scripts.
