const { test } = require('node:test');
const assert = require('node:assert/strict');
const { suggestIndustry } = require('./industry-mapping.cjs');
const { prepare } = require('./prepare-import.cjs');
const labels = ['دولت و بخش عمومی', 'بیمه', 'بازار سرمایه', 'هلدینگ‌ها و شرکت‌های سرمایه‌گذاری', 'امنیت سایبری و خدمات اعتماد دیجیتال', 'پرداخت و فین‌تک', 'فناوری اطلاعات و ارتباطات', 'بانکداری', 'آموزش و پژوهش', 'دارو و سلامت', 'حمل‌ونقل و لجستیک', 'سایر خدمات', 'تجارت و بازرگانی', 'ساختمان، عمران و املاک', 'برق، انرژی و آب', 'معدن و صنایع معدنی', 'خودرو و صنایع وابسته', 'نفت، گاز و پتروشیمی', 'تولید و صنایع کارخانه‌ای'];
const catalogue = labels.map((name, index) => ({ id: String(index), name }));
const row = { 'نام شرکت': 'شرکت نمونه', 'گروه فعالیت': 'صنعت و تولید', 'زیرمجموعه': '', 'حوزه فعالیت': '', 'ردیف': '۱' };
test('refines broad activity groups using actual subtypes rather than assigning all financial firms to banking', () => {
  for (const [subtype, expected] of [['بیمه اتکایی', 'بیمه'], ['کارگزاری بازار سرمایه', 'بازار سرمایه'], ['PSP و پرداخت الکترونیک', 'پرداخت و فین‌تک'], ['امنیت سایبری', 'امنیت سایبری و خدمات اعتماد دیجیتال'], ['دارویی و سلامت صنعتی', 'دارو و سلامت'], ['نیروگاه و تولید برق', 'برق، انرژی و آب']]) {
    assert.equal(suggestIndustry({ ...row, 'زیرمجموعه': subtype }, catalogue).industryName, expected);
  }
});
test('flags absent agriculture category without inventing a new industry', () => {
  const result = suggestIndustry({ ...row, 'گروه فعالیت': 'کشاورزی و منابع طبیعی' }, catalogue);
  assert.equal(result.industryName, 'تولید و صنایع کارخانه‌ای'); assert.equal(result.mappingNeedsReview, true);
});
test('a holding legal structure does not override the supplied activity group', () => {
  const result = suggestIndustry({ ...row, 'گروه فعالیت': 'فناوری اطلاعات و بانکداری دیجیتال', 'وضعیت حقوقی': 'هلدینگ / گروه شرکتی' }, catalogue);
  assert.equal(result.industryName, 'فناوری اطلاعات و ارتباطات');
});
test('energy-exchange brokerage remains capital markets despite a broad energy source group', () => {
  const result = suggestIndustry({ ...row, 'گروه فعالیت': 'انرژی، نفت و پتروشیمی', 'زیرمجموعه': 'انرژی و زیرساخت انرژی', 'حوزه فعالیت': 'کارگزاری بورس، فرابورس، بورس کالا، بورس انرژی' }, catalogue);
  assert.equal(result.industryName, 'بازار سرمایه');
});
test('real-estate asset management is not confused with financial portfolio management', () => {
  const result = suggestIndustry({ ...row, 'گروه فعالیت': 'ساختمان، عمران و املاک', 'زیرمجموعه': 'املاک و مدیریت دارایی‌های ملکی' }, catalogue);
  assert.equal(result.industryName, 'ساختمان، عمران و املاک');
});
test('missing industry labels fail closed instead of guessing an ID', () => {
  assert.throws(() => suggestIndustry(row, []), /must exist exactly once/);
});
test('preserves duplicate source rows and flags duplicate national IDs without deleting or merging', () => {
  const result = prepare([{ ...row, 'شناسه ملی': '۰۱۰۱۲۳۴۵۶۷۸' }, { ...row, 'ردیف': '۲', 'شناسه ملی': '01012345678' }], catalogue, 'org', 'hash');
  assert.equal(result.entries.length, 2); assert.equal(result.entries[0].nationalId, '01012345678');
  assert.equal(result.duplicateNationalIds.length, 1); assert.equal(result.duplicateNames.length, 1);
  assert.notEqual(result.entries[0].importKey, result.entries[1].importKey);
});
test('rejects malformed IDs and repeated provenance keys', () => {
  assert.throws(() => prepare([{ ...row, 'شناسه ملی': '123' }], catalogue, 'org', 'hash'), /Invalid national ID/);
  assert.throws(() => prepare([row, row], catalogue, 'org', 'hash'), /Duplicate original source row/);
});
