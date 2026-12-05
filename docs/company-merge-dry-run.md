# Duplicate company merge review — report only

The operator approved reviewing these five mappings on 2026-12-05:

| National ID | Retain | Review for merge |
| --- | --- | --- |
| 10101442993 | facbe413-8d73-41f4-bf84-de5fe6f9b31f | a8288009-5773-4b1b-a2a8-1bf411710b59 |
| 10320311482 | 8f808d11-c0f9-40a7-84aa-d7e72b31bd74 | 27a0914f-9565-4cfd-88f8-c785d3d79ea7 |
| 10380072865 | f8b646b7-1042-4000-887d-5276cfd091ea | e7e785c9-0b59-4c31-977b-9c3b9cfb1c17 |
| 14006009520 | 44d79513-74e1-4c2b-a6bc-efbb73d78541 | b027e3f9-c64f-455b-ab86-5491828577d2 |
| 14012522699 | 29f0a7e3-1d69-459c-b715-396fb65e84b5 | 6fc510c5-df62-4ab1-81e3-9e6e73ae2ca6 |

Organization: `00000000-0000-4000-8000-000000000001`. Insurance retains the active Tehran branch record and its legal name; the report does not rename it or turn it into a branch automatically. The operator subsequently reversed Postbank's survivor: retain the company WITH a logo (`44d79513...`), not the older no-logo company. The table and report now reflect that override. The other active pairs remain review-only and are not part of cleanup apply.

`tools/sql/company-merge-dry-run.sql` starts a repeatable-read, read-only transaction and ends with ROLLBACK. It checks both IDs, tenant, national ID, survivor status, and exact group size before reporting each pair. A changed/missing record stops the report. It requires superuser/BYPASSRLS to avoid undercounting hidden relations.

Report entries:

- `KEEP` / `MERGE`: proposed surviving/source company IDs.
- `FILL_CANDIDATE`: target field is empty; review before copying (coupled references and snapshots need consistency checks).
- `REVIEW_FIELD`: both fields contain different values; no automatic overwrite.
- `COMPANY_RELATION`: FK counts on both sides, including hierarchy.
- `CHECK_UNIQUE`: unique indexes that must be checked before moving related rows.
- `PERSON_MATCH`: person pairs with equal nonempty normalized national codes or equal trimmed names. These are review candidates, not proof of identity. Different codes/same names must not be blindly merged. Phones, email, title, department and person child data still need review.
- `PERSON_RELATION`: FK child counts for people, including contact details, tasks and opportunity contacts.
- `PERSON_CODE_COLLISION`: equal normalized national-code values among people of the pair (including empty strings). Raw uniqueness may block a move; identity must be reviewed before choosing a deduplication/correction strategy.

Declared FK discovery does not cover IDs embedded in JSON, audit snapshots, generic entity references, attachments/conversations or external integrations. A future apply tool must inventory those, validate people identity/conflicts, preserve source data and aliases in audit, and protect all changes with a transaction, backup and explicit confirmation. No apply/merge command is included here. Do not retry the unique-national-ID migration until an approved merge/correction is actually completed and its preflight reports no duplicates.

Run the report using the existing database container, without rebuilding/restarting the API:

```bash
docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < tools/sql/company-merge-dry-run.sql
```

Source reviewed only; no database execution or merge has been performed by the coding agent. Run on a restored backup first where available. Treat report output as confidential customer data.
