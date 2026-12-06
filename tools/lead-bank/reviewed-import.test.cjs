const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { approved, validateApprovedPlan, renderSql } = require('./generate-reviewed-import.cjs');
const sample = [{ legalName: "شرکت '); DROP TABLE companies; --", nationalId: null, sourceRow: 934 }];
const sql = renderSql(sample, { ...approved, rows: 1, fallbackRows: 0 });

test('generator pins the exact operator-approved input, mapping and organization', () => {
  assert.equal(approved.rows, 977); assert.equal(approved.fallbackRows, 124);
  assert.throws(() => validateApprovedPlan({ schemaVersion: 1, organizationId: 'other', entries: [] }), /exact operator-approved/);
  assert.throws(() => validateApprovedPlan({ schemaVersion: 1, organizationId: approved.organizationId, sourceHash: approved.sourceHash, entries: Array(977).fill({}) }), /exact operator-approved/);
});
test('private text is embedded as checksummed base64, not interpolated SQL literals', () => {
  assert.equal(sql.includes(sample[0].legalName), false);
  const encoded = sql.match(/decode\('([A-Za-z0-9+/=]+)', 'base64'\)/)[1];
  assert.deepEqual(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')), sample);
  assert.ok(sql.includes(createHash('sha256').update(JSON.stringify(sample)).digest('hex')));
});
test('write simulation defaults to rollback and only inserts bank records and audit', () => {
  assert.match(sql, /\\set ON_ERROR_STOP on/); assert.match(sql, /\\set apply false/);
  assert.match(sql, /\\if :apply\s+COMMIT;[\s\S]*\\else\s+ROLLBACK;/);
  assert.match(sql, /INSERT INTO lead_bank_entries/); assert.match(sql, /INSERT INTO audit_logs/);
  assert.doesNotMatch(sql, /^\s*(?:UPDATE|DELETE FROM)\s+(?:companies|opportunities|lead_bank_entries)\b/im);
  assert.doesNotMatch(sql, /INSERT INTO (?:companies|opportunities)\b/);
});
test('preflight locks writers and fails closed on missing migration, catalogue drift and fresh duplicates', () => {
  for (const fragment of ['rolsuper OR rolbypassrls', "to_regclass('public.lead_bank_entries')", 'LOCK TABLE public.companies, public.industries IN SHARE MODE', 'LOCK TABLE public.lead_bank_entries IN SHARE ROW EXCLUSIVE MODE', 'i.name IS DISTINCT FROM s."industryName"', 'matches an existing active/archived company', 'another bank entry outside this batch']) assert.ok(sql.includes(fragment), fragment);
});
test('idempotent replays preserve later edits/conversions and do not resurrect deleted records', () => {
  assert.match(sql, /Existing import key has no matching import provenance/);
  assert.match(sql, /previously imported record was deleted/);
  assert.match(sql, /imported \+ already_imported <> expected_rows OR audit_count <> imported/);
  assert.match(sql, /'READY', 1, now\(\), now\(\)/);
  assert.match(sql, /"sourceRow" IN \(51, 273, 724, 757\)/);
  assert.match(sql, /"sourceRow" = 934/);
});
