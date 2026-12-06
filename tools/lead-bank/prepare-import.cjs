const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const XLSX = require('xlsx');
const { normalized, suggestIndustry } = require('./industry-mapping.cjs');

function prepare(rows, catalogue, organizationId, sourceHash) {
  const digit = text => String(text || '').replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).trim();
  const entries = rows.map((row, index) => {
    const nationalId = digit(row['شناسه ملی']);
    if (nationalId && !/^\d{11}$/.test(nationalId)) throw new Error(`Invalid national ID at input row ${index + 2}`);
    const legalName = String(row['نام شرکت'] || '').trim();
    if (!legalName || legalName.length > 300) throw new Error(`Invalid legal name at input row ${index + 2}`);
    const sourceRow = Number(digit(row['ردیف']));
    if (!Number.isSafeInteger(sourceRow) || sourceRow < 1) throw new Error(`Missing original source row at input row ${index + 2}`);
    return { legalName, nationalId: nationalId || null, normalizedName: normalized(legalName).toLowerCase(),
      ...suggestIndustry(row, catalogue), originalActivityGroup: row['گروه فعالیت'], sourceSubtype: row['زیرمجموعه'],
      sourceBank: row['بانک'] || '', sourceParent: row['شرکت مادر / مسیر ارتباط'] || '',
      sourceRow, importKey: `lead-list:${sourceHash}:${sourceRow}` };
  });
  if (new Set(entries.map(row => row.importKey)).size !== entries.length) throw new Error('Duplicate original source row keys');
  const groupBy = key => {
    const groups = new Map();
    for (const entry of entries) { const value = key(entry); if (value) groups.set(value, [...(groups.get(value) || []), entry]); }
    return [...groups.entries()].filter(([, values]) => values.length > 1).map(([value, values]) => ({ value, sourceRows: values.map(row => row.sourceRow), names: values.map(row => row.legalName) }));
  };
  return { schemaVersion: 1, organizationId, sourceHash, entries,
    duplicateNationalIds: groupBy(row => row.nationalId),
    duplicateNames: groupBy(row => row.normalizedName.replace(/\s/g, '')),
    summary: { rows: entries.length, fallbackRows: entries.filter(row => row.mappingNeedsReview).length,
      industries: Object.fromEntries([...new Set(entries.map(row => row.industryName))].sort().map(name => [name, entries.filter(row => row.industryName === name).length])) } };
}

function main() {
  const args = process.argv.slice(2);
  const value = name => args[args.indexOf(name) + 1];
  if (!['--leads', '--catalogue', '--organization', '--out'].every(name => args.includes(name) && value(name))) throw new Error('Usage: node tools/lead-bank/prepare-import.cjs --leads remaining-leads.csv --catalogue industries.json --organization UUID --out NEW_DIRECTORY');
  const catalogue = JSON.parse(fs.readFileSync(value('--catalogue'), 'utf8'));
  const organizationId = value('--organization');
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(organizationId)) throw new Error('Invalid organization ID');
  if (!Array.isArray(catalogue) || catalogue.some(row => typeof row.name !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(row.id))) throw new Error('Invalid catalogue');
  const input = fs.readFileSync(value('--leads'));
  const isCsv = path.extname(value('--leads')).toLowerCase() === '.csv';
  const workbook = isCsv
    ? XLSX.read(input.toString('utf8').replace(/^\ufeff/, ''), { type: 'string', raw: true, FS: ',' })
    : XLSX.read(input, { type: 'buffer', raw: true });
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { defval: '', raw: false });
  const plan = prepare(rows, catalogue, organizationId, createHash('sha256').update(input).digest('hex'));
  const out = path.resolve(value('--out'));
  fs.mkdirSync(out); // Refuse to overwrite any existing review artefacts.
  fs.writeFileSync(path.join(out, 'lead-bank-plan.json'), JSON.stringify(plan, null, 2));
  const report = [['ردیف اصلی', 'نام شرکت', 'شناسه ملی', 'گروه فعالیت اصلی', 'زیرمجموعه', 'صنعت پیشنهادی', 'شناسه صنعت', 'دلیل نگاشت', 'نیازمند بررسی'], ...plan.entries.map(row => [row.sourceRow, row.legalName, row.nationalId || '', row.originalActivityGroup, row.sourceSubtype, row.industryName, row.industryId, row.mappingReason, row.mappingNeedsReview ? 'بله' : 'خیر'])];
  const csv = '\ufeff' + report.map(row => row.map(cell => '"' + String(cell ?? '').replace(/"/g, '""') + '"').join(',')).join('\r\n');
  fs.writeFileSync(path.join(out, 'industry-mapping.csv'), csv);
  const fallbacks = [report[0], ...report.slice(1).filter(row => row[row.length - 1] === 'بله')];
  fs.writeFileSync(path.join(out, 'mapping-needs-review.csv'), '\ufeff' + fallbacks.map(row => row.map(cell => '"' + String(cell ?? '').replace(/"/g, '""') + '"').join(',')).join('\r\n'));
  fs.writeFileSync(path.join(out, 'duplicate-review.json'), JSON.stringify({ nationalIds: plan.duplicateNationalIds, names: plan.duplicateNames }, null, 2));
  const duplicates = [['نوع تطبیق', 'مقدار تطبیق', 'ردیف اصلی', 'نام شرکت', 'شناسه ملی', 'بانک', 'شرکت مادر / مسیر ارتباط']];
  for (const [type, groups] of [['شناسه ملی یکسان', plan.duplicateNationalIds], ['نام یکسان، هویت قطعی نیست', plan.duplicateNames]]) {
    for (const group of groups) for (const sourceRow of group.sourceRows) {
      const entry = plan.entries.find(row => row.sourceRow === sourceRow);
      duplicates.push([type, group.value, entry.sourceRow, entry.legalName, entry.nationalId || '', entry.sourceBank, entry.sourceParent]);
    }
  }
  fs.writeFileSync(path.join(out, 'duplicate-review.csv'), '\ufeff' + duplicates.map(row => row.map(cell => '"' + String(cell ?? '').replace(/"/g, '""') + '"').join(',')).join('\r\n'));
  console.log(JSON.stringify({ ...plan.summary, duplicateNationalIdGroups: plan.duplicateNationalIds.length, duplicateNameGroups: plan.duplicateNames.length, out }, null, 2));
  console.log('OFFLINE PLAN ONLY. No database changes. Resolve duplicate national IDs and review fallback mappings before generating an apply script.');
}
if (require.main === module) { try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; } }
module.exports = { prepare };
