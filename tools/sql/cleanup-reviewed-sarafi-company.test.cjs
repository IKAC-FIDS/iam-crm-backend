const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const sql = readFileSync(join(__dirname, 'cleanup-reviewed-sarafi-company.sql'), 'utf8');

test('fixed approved source, survivor, national ID, tenant and counts', () => {
  assert.match(sql, /source_id constant text := '27a0914f-9565-4cfd-88f8-c785d3d79ea7'/);
  assert.match(sql, /target_id constant text := '8f808d11-c0f9-40a7-84aa-d7e72b31bd74'/);
  assert.match(sql, /org_id constant text := '00000000-0000-4000-8000-000000000001'/);
  assert.equal((sql.match(/IS DISTINCT FROM '10320311482'/g) || []).length, 2);
  assert.match(sql, /Expected 5 source people/);
  assert.match(sql, /Expected 5 retained people/);
  assert.match(sql, /n <> 1 OR deleted_people <> 5/);
});

test('rollback default, audit snapshots, dependency blockers and no transfers', () => {
  assert.match(sql, /\\set ON_ERROR_STOP on/);
  assert.match(sql, /\\set apply false/);
  assert.match(sql, /\\if :apply\s+COMMIT;[\s\S]*\\else\s+ROLLBACK;/);
  assert.match(sql, /FOR UPDATE/);
  assert.match(sql, /rolsuper OR rolbypassrls/);
  assert.match(sql, /sarafi_assert_no_refs\('people'::regclass, person_row.id, 'PERSON'\)/);
  assert.match(sql, /sarafi_assert_no_refs\('companies'::regclass, source_id, 'COMPANY'\)/);
  assert.equal((sql.match(/INSERT INTO audit_logs/g) || []).length, 2);
  assert.match(sql, /IS DISTINCT FROM target_row/);
  assert.match(sql, /IS DISTINCT FROM target_people/);
  assert.deepEqual([...sql.matchAll(/^\s*DELETE FROM (\w+)/gm)].map(match => match[1]), ['people', 'companies']);
  assert.doesNotMatch(sql, /^\s*UPDATE\b/im);
});

test('record variables do not shadow PostgreSQL catalog aliases', () => {
  const declarations = [...sql.matchAll(/DECLARE([\s\S]*?)BEGIN/g)].map(match => match[1]).join('\n');
  const records = new Set([...declarations.matchAll(/\b([a-z_]\w*)\s+record\b/gi)].map(match => match[1]));
  for (const match of sql.matchAll(/(?:JOIN|FROM)\s+pg_\w+\s+([a-z_]\w*)\b/gi)) {
    assert.equal(records.has(match[1]), false, `Record variable shadows ${match[1]}`);
  }
});
