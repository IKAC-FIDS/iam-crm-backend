const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const sql = readFileSync(join(__dirname, 'cleanup-reviewed-khorasan-company.sql'), 'utf8');

test('PL/pgSQL record variables do not shadow catalog aliases', () => {
  const declarations = [...sql.matchAll(/DECLARE([\s\S]*?)BEGIN/g)].map(match => match[1]).join('\n');
  const recordNames = new Set([...declarations.matchAll(/\b([a-z_]\w*)\s+record\b/gi)].map(match => match[1]));
  const catalogAliases = [...sql.matchAll(/(?:JOIN|FROM)\s+pg_\w+\s+([a-z_]\w*)\b/gi)].map(match => match[1]);
  for (const alias of catalogAliases) assert.equal(recordNames.has(alias), false, `Record variable shadows catalog alias ${alias}`);
  assert.match(sql, /FOR activity_row IN SELECT \* FROM activities/);
  assert.doesNotMatch(sql, /\bFOR a IN\b/);
});

test('rollback default, approved identity pair and deletion bounds remain intact', () => {
  assert.match(sql, /\\set apply false/);
  assert.match(sql, /ROLLBACK;/);
  assert.match(sql, /0343abce-0951-468d-869b-927f5110d40a/);
  assert.match(sql, /64dcf655-bafb-419f-82b5-86710a52f2b9/);
  assert.match(sql, /deleted_people <> 14 OR deleted_activities <> 5/);
  assert.doesNotMatch(sql, /^\s*DELETE FROM (meetings|opportunities|tasks)\b/im);
});
