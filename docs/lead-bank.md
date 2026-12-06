# Lead bank

## Separation and lifecycle

`LeadBankEntry` is independent of Company and Opportunity. READY entries do not appear in sales company lists, selectors, dashboards or opportunity pipelines. Required raw fields: company name and an existing Industry ID. National ID is optional until conversion. Source activity group, original spreadsheet row and import key preserve provenance for reviewed imports.

Library UI: `/admin/libraries/leads`. Search and industry/status filtering use server pagination. READY entries can be edited/deleted with revision guards; deletion requires UI confirmation and records the original entry in audit. Converted entries are retained as history and cannot be edited or deleted via this API. A company link is shown only to users with company view permission.

Conversion requires an 11-digit normalized national ID, an existing industry, an active INTERNAL owner with active membership in the same organization, and a successful server-side registry lookup with a nonempty legal name and matching national ID. UI previews lookup results; backend fetches/verifies its own response (existing 24-hour registry cache applies) and never trusts client-supplied company fields. Lookup failure blocks conversion; no manual fallback is enabled. Changed national ID invalidates the UI preview. A different registry legal name is highlighted for operator review.

Only supported registry fields are mapped into the standard company creation path. Existing quota reservation, company national-ID uniqueness, hierarchy defaults and cached registry-person import remain in effect. Existing active OR archived companies cause a conflict; they are never silently reassigned or merged. Registry-person import and standard company audit occur after the company transaction as before. If those post-commit steps fail, retrying conversion safely returns the converted company's ID without creating it twice.

The lead revision claim, company insert, converted lead marker and conversion audit use one transaction. A lost claim or changed revision rolls back. Company creation from normal forms has no lifecycle callback and retains existing behavior. No Opportunity is created: transfer means creating an owned sales company at the existing default LEAD stage. Create an actual opportunity later through the existing sales workflow.

## Permissions and deployment

Conversion assignment now mirrors the task form controls: SELF (default), TEAM or ORGANIZATION, using the same searchable `TaskOptionSelect` component for teams/responsible users. Additive `/lead-bank/assignment-teams` and `/lead-bank/assignment-owners` endpoints provide server-side search/pagination under view + convert permissions; the old owners endpoint is retained for compatibility. Teams must be active in the current organization. Team users are filtered by active organization membership's team ID (not the user's legacy global team). Changing scope/team clears prior selections. SELF enforces the acting user; TEAM requires an active team and an explicitly selected active internal member; ORGANIZATION requires an explicitly selected active internal organization member. Unlike tasks' optional unassigned execution responsibility, company conversion still requires a concrete owner; no arbitrary default team member is chosen. Team/scope are selection context and recorded in conversion audit, not a new team-ownership model for Company. Raw bank entries remain unassigned until conversion. Validation is repeated inside the company-creation transaction. Requires backend + frontend deployment, no migration or repeat import.

New manual registrations now require a nonempty company name AND an 11-digit normalized national ID (plus existing industry). Creation rejects a matching name OR national ID in any READY/CONVERTED bank entry or active/archived company within the current organization. Duplicate-name comparison normalizes NFKC, Arabic/Persian letters and digits, removes spacing/punctuation and an optional leading `شرکت`; no fuzzy matching is used. The predicate check and bank insert run together at SERIALIZABLE isolation; serialization races return a safe conflict instead of silently retrying an unchecked write. This is application-path enforcement, not a new global unique-name index (the approved import intentionally retained repeated names). Legacy imported rows with NULL national IDs and their edit/transfer behavior are preserved. No migration or repeat import is required. PostgreSQL execution and real concurrent requests have not been tested by the agent.

Registry-name replacement now requires a separate explicit confirmation in the transfer modal when normalized names differ (Arabic/Persian characters and whitespace normalized, no fuzzy identity matching). Rejecting or closing that confirmation discards the lookup and does not save/transfer anything. Accepting previews the registry name; persistence occurs only with final transfer. Backend requires the exact `acceptedRegistryLegalName` when names differ and rejects stale acceptance if the registry response changes. Lead `legalName` and `normalizedName` are updated inside the same company-creation/conversion transaction. Audit keeps the previous name and records the explicit replacement decision. This change requires backend + frontend deployment, no additional migration or repeat import.

- `library:lead-bank:view`: list/search and industry choices.
- `library:lead-bank:manage` + view: create/edit/delete READY entries.
- `library:lead-bank:convert` + view: owner choices, lookup and conversion.

The migration registers permissions but does NOT grant them to any role. Assign them explicitly through role management, then refresh the user's session. The underlying company-creation service still enforces its existing BOARDS restriction. Conversion permission intentionally authorizes company creation for this restricted flow without granting general-purpose company edit/create permissions. This does not grant company detail visibility.

Migration `20261206090000_lead_bank` is additive and follows the company national-ID uniqueness migration. Review pending migration status and take a fresh backup before operator deployment. No migration or production database changes were executed by the coding agent. A full build, provider integration, real concurrent requests and browser/E2E flows have not been certified; targeted unit/UI tests and lint are separate from those checks.

## Initial spreadsheet import: offline mapping prepared, not applied

Latest input `lead.xlsx`: 1,150 data rows. 146 matching rows were excluded automatically; the user reviewed the approximate-match report and approved excluding 23 more. Exactly two بیمه اتکایی امین rows and one داروسازی ثامن row from that report remain. Final working file has 981 rows, not necessarily 981 distinct companies. Original files and Google Sheet are unchanged. Versioned local output: `Desktop/lead-matching-results-final/`.

Do not silently deduplicate repeated names: different national IDs must remain separate, and repeated source rows need explicit review. Initial import is NOT part of the migration/seed and has not run. Do not commit private lead data to the repository.

The operator supplied the production catalogue (20 industries). Offline mapping uses those exact IDs and names, not seed data. Group activity is refined by subtype/activity where a broad group would misclassify (e.g. energy-exchange brokerage remains capital markets, real-estate asset management is not financial portfolio management). No industry is created. The read-only catalogue export can be refreshed with:

```bash
cd /opt/CRM/iam-crm-backend
umask 077
docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > /opt/CRM/backups/lead-bank-industries.csv <<'SQL'
COPY (SELECT id, name, description FROM industries ORDER BY name, id)
TO STDOUT WITH (FORMAT CSV, HEADER TRUE, ENCODING 'UTF8');
SQL
```

Map source `گروه فعالیت` to that catalogue; preserve original group text and flag low-confidence matches for review rather than inventing industries. Prepare an idempotent fixed-organization import with file hash/source-row keys, existing company/bank national-ID preflight, audit snapshots, default rollback simulation, fresh backup and paused writers before explicit apply. Import must only write lead-bank entries, never Company or Opportunity. Empty national IDs stay NULL, not zero-padded guesses. National IDs with incompatible duplicate names require review.

### Offline preparation tooling

`tools/lead-bank/prepare-import.cjs` reads a UTF-8 CSV or XLSX, a JSON catalogue (`[{id,name}]`), and an explicit organization UUID. It writes a NEW output directory and refuses to overwrite an existing one. It never connects to a database. Example (private inputs/outputs must stay outside the repository):

```powershell
node tools/lead-bank/prepare-import.cjs --leads "C:\path\remaining-leads.csv" --catalogue "C:\path\industries.json" --organization 00000000-0000-4000-8000-000000000001 --out "C:\path\NEW-review-directory"
node --test tools/lead-bank/industry-mapping.test.cjs
```

Current reviewed-input mapping: 981 rows, 19 selected existing industries. 126 rows use fallback categories (including agriculture without a direct catalogue category and specialist services without their own industry); see `mapping-needs-review.csv`. Full mapping: `industry-mapping.csv`. Local latest output is `Desktop/lead-bank-import-review-v2/`. All rows remain in the JSON plan; there are no database writes or automatic duplicate deletions.

`duplicate-review.csv` identifies 38 normalized-equal name groups (42 extra rows; names alone are not proof of identity). This includes the explicitly retained two Amin reinsurance rows. Keep name-only duplicates until identity is known. One definite national-ID duplicate is present: شرکت توسعه نیشکر و صنایع جانبی, `10101256492`, original list rows 51 and 273. Resolve that duplicate explicitly before generating the transactional import script, because the lead-bank national-ID unique index correctly disallows two entries with the same nonempty ID. Preserve both source references if consolidated. No SQL import/apply artefact has been generated yet.

### Subsequent explicit four-row exclusion (supersedes the preceding counts)

The operator then explicitly approved excluding BOTH توسعه نیشکر و صنایع جانبی rows (original list numbers 51 and 273, national ID `10101256492`) and BOTH بیمه اتکایی امین rows (original list numbers 724 and 757). These four rows were removed only from a new local import-list version, not from production or the Google Sheet. داروسازی ثامن (original list row 934) remains.

Latest input: `Desktop/lead-matching-results-approved-977/remaining-leads.csv` and `.xlsx`, 977 rows, 173 excluded rows in total. Original inputs and earlier review versions remain intact. Latest offline mapping: `Desktop/lead-bank-import-review-977/`, 977 entries, ZERO duplicate nonempty national-ID groups, 36 repeated-name groups retained, 124 fallback mappings still requiring review. The previous request to retain Amin's two rows is superseded by this specific later authorization. No additional exclusions or mapping approvals are inferred, and no database import has run.

### Reviewed import generator (offline, private)

`tools/lead-bank/generate-reviewed-import.cjs` renders the exact operator-approved 977-row plan into one SQL file. It pins the approved organization, source SHA256, entry SHA256, row count and fallback count; any divergence aborts. Only checksums are embedded; names/IDs are carried as checksummed base64, not interpolated literals. The rendered file is private lead data and must NOT be committed. Example (outputs live outside the repository):

```powershell
node tools/lead-bank/generate-reviewed-import.cjs "C:\path\lead-bank-plan.json" "C:\path\import-977.sql" --approved-mappings
node --test tools/lead-bank/reviewed-import.test.cjs tools/lead-bank/industry-mapping.test.cjs
```

The script is a WRITE simulation defaulting to `ROLLBACK`. It requires superuser/BYPASSRLS (the same `db` service path as the cleanup scripts), refuses to run before the lead-bank migration exists, locks `companies`/`industries`/`lead_bank_entries`, validates the pinned payload checksum, staged count, provenance keys, exclusion of source rows 51/273/724/757 and retention of row 934, verifies catalogue IDs/names, then preflights fresh duplicates against existing companies and bank entries using a conservative normalization (exact name ignoring punctuation/whitespace and the `شرکت` prefix; Persian/Arabic letters unified). It inserts ONLY `lead_bank_entries` plus `audit_logs`, writes nothing to `companies`/`opportunities`, and verifies sales inventory counts unchanged. Replay is idempotent via `importKey` and preserves later edits/conversions; deleted imported records are not resurrected.

Run order on the server (backend migration must already be applied and the container restarted):

```bash
cd /opt/CRM/iam-crm-backend
docker compose stop api
mkdir -p /opt/CRM/backups; umask 077
backup="/opt/CRM/backups/before-lead-import-$(date +%Y%m%d-%H%M%S).dump"
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$backup" &&
test -s "$backup" && docker compose exec -T db pg_restore --list < "$backup" > /dev/null && echo "BACKUP_OK: $backup"

# simulation (rolls back)
docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < /path/to/import-977.sql

# apply only after a clean reviewed simulation
docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -v apply=true -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < /path/to/import-977.sql
docker compose start api
```

The new `lead_bank_entries` table needs runtime-role privileges before the UI can read it. The default-privileges setup in `scripts/rls-runtime-role.sql` grants the runtime role access to tables created by the migration owner; verify `iam_crm_runtime` has SELECT/INSERT/UPDATE/DELETE on `lead_bank_entries` after deploy and grant if the default was not in effect. No such SQL has been executed by the coding agent.
