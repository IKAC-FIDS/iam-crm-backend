// Offline classification only. No database or provider calls, no new industries.
function normalized(value) {
  return String(value || '').normalize('NFKC').replace(/ي/g, 'ی').replace(/ك/g, 'ک')
    .replace(/(?:\s|\u200c|\u200d|\u200e|\u200f)+/g, ' ').trim();
}

function suggestIndustry(row, catalogue) {
  const group = normalized(row['گروه فعالیت']);
  const subtype = normalized(row['زیرمجموعه']);
  const activity = normalized(row['حوزه فعالیت']);
  const name = normalized(row['نام شرکت']);
  const detail = `${subtype} ${activity}`;
  let industry, reason, needsReview = false;
  const pick = (label, why, review = false) => { industry = label; reason = why; needsReview = review; };

  if (/حاکمیتی|سیاست گذاری/.test(group)) pick('دولت و بخش عمومی', 'گروه حاکمیتی و عمومی');
  else if (/بیمه/.test(subtype) || /بیمه/.test(name) && /خدمات مالی/.test(group)) pick('بیمه', 'فعالیت بیمه‌ای و اتکایی');
  else if (/کارگزاری بازار سرمایه|کارگزاری.*بورس|خدمات بازار سرمایه|صندوق.*سرمایه|مدیریت دارایی و پرتفوی|تأمین سرمایه|تامین سرمایه|سبدگردان/.test(detail) || /^مدیریت دارایی$/.test(subtype)) pick('بازار سرمایه', 'کارگزاری، صندوق، مدیریت دارایی مالی یا تأمین سرمایه');
  else if (/سرمایه گذاری و هلدینگ/.test(group) || /^هلدینگ سرمایه گذاری|^هلدینگ چندرشته/.test(activity)) pick('هلدینگ‌ها و شرکت‌های سرمایه‌گذاری', 'گروه فعالیت یا شرح فعالیت هلدینگ سرمایه‌گذاری');
  else if (/امنیت سایبری|امضای دیجیتال|احراز هویت|PKI|گواهی دیجیتال/i.test(detail)) pick('امنیت سایبری و خدمات اعتماد دیجیتال', 'خدمات امنیت، هویت یا اعتماد دیجیتال');
  else if (/PSP|فین تک|پرداخت|رمزارز|رمز ارز|بلاکچین|توکن|بانکداری باز|کیف پول|دارایی دیجیتال/i.test(subtype)) pick('پرداخت و فین‌تک', 'فعالیت پرداخت، فین‌تک یا دارایی دیجیتال');
  else if (/فناوری اطلاعات و بانکداری دیجیتال/.test(group)) pick('فناوری اطلاعات و ارتباطات', 'نرم‌افزار، زیرساخت و خدمات فناوری');
  else if (/بانکداری شرکتی/.test(subtype)) pick('بانکداری', 'بانکداری شرکتی');
  else if (/آموزش|پژوهش/.test(subtype)) pick('آموزش و پژوهش', 'فعالیت آموزشی یا پژوهشی');
  else if (/دارو|سلامت|پزشکی/.test(subtype) && !/غذایی.*کشاورزی/.test(subtype)) pick('دارو و سلامت', 'فعالیت دارویی یا سلامت');
  else if (/حمل و نقل|لجستیک|ترابری|پایانه/.test(subtype)) pick('حمل‌ونقل و لجستیک', 'حمل‌ونقل و زنجیره تأمین');
  else if (/هتل|اقامتی|گردشگری|رفاهی|پشتیبانی|نیروی انسانی|حقوقی|وصول مطالبات|مشاوره|حسابرسی|حسابداری|ارزیابی|صرافی|لیزینگ/.test(subtype)) pick('سایر خدمات', 'نزدیک‌ترین دسته موجود برای خدمات تخصصی بدون صنعت مستقل', true);
  else if (/بازرگانی|تجارت/.test(subtype) && !/عمومی/.test(subtype)) pick('تجارت و بازرگانی', 'فعالیت بازرگانی یا توزیع');
  else if (/ساختمان|عمران|املاک/.test(group)) pick('ساختمان، عمران و املاک', 'ساختمان، شهرسازی یا املاک');
  else if (/نیروگاه|برق|تجدیدپذیر|آب و فاضلاب|آب و منابع/.test(subtype) || /انرژی و زیرساخت انرژی/.test(subtype) && /برق|نیروگاه/.test(activity)) pick('برق، انرژی و آب', 'فعالیت برق، آب یا انرژی تجدیدپذیر');
  else if (/فولاد|معدن|فلزات/.test(subtype)) pick('معدن و صنایع معدنی', 'فعالیت معدن و فلزات');
  else if (/خودرو/.test(subtype) && /خودرو|قطعه ساز|اتومبیل|خودروساز/.test(`${name} ${activity}`)) pick('خودرو و صنایع وابسته', 'تولید خودرو یا قطعات مرتبط');
  else if (/نفت|گاز|پتروشیمی|پتروپالایش/.test(`${group} ${subtype}`)) pick('نفت، گاز و پتروشیمی', 'زنجیره نفت، گاز یا پتروشیمی');
  else if (/کشاورزی|منابع طبیعی/.test(group)) pick('تولید و صنایع کارخانه‌ای', 'صنعت کشاورزی در کاتالوگ موجود نیست؛ نزدیک‌ترین دسته عمومی تولید', true);
  else if (/صنعت و تولید/.test(group)) pick('تولید و صنایع کارخانه‌ای', 'تولید صنعتی، غذایی، سیمان یا ماشین‌آلات');
  else pick('سایر خدمات', 'گروه گسترده یا فاقد صنعت متناظر مستقیم؛ نیازمند بررسی', true);

  const match = catalogue.filter(item => normalized(item.name) === normalized(industry));
  if (match.length !== 1) throw new Error(`Industry must exist exactly once in supplied catalogue: ${industry}`);
  return { industryId: match[0].id, industryName: match[0].name, mappingReason: reason, mappingNeedsReview: needsReview };
}

module.exports = { normalized, suggestIndustry };
