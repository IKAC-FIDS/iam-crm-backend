export const EXECUTION_PERMISSIONS = [
  { action: 'execution-pipeline:view', description: 'مشاهده پایپلاین‌های اجرایی' },
  { action: 'execution-pipeline:manage', description: 'مدیریت پایپلاین‌ها، مراحل و مسیرهای اجرایی' },
  { action: 'execution-case:view', description: 'مشاهده پرونده‌های اجرایی خود و ایجادشده توسط خود' },
  { action: 'execution-case:view-team', description: 'گسترش دامنه مشاهده پرونده‌های اجرایی به تیم عضویت فعال' },
  { action: 'execution-case:view-organization', description: 'گسترش دامنه مشاهده پرونده‌های اجرایی به کل سازمان' },
  { action: 'execution-case:create', description: 'ایجاد پرونده اجرایی از فرصت فروش' },
  { action: 'execution-case:update', description: 'ویرایش پرونده اجرایی، چک‌لیست، یادداشت و ارتباط تسک' },
  { action: 'execution-case:assign', description: 'واگذاری پرونده اجرایی به تیم و مسئول' },
  { action: 'execution-case:change-stage', description: 'تغییر مرحله پرونده اجرایی در مسیرهای مجاز' },
  { action: 'execution-case:close', description: 'تکمیل یا لغو پرونده اجرایی در مرحله پایانی' },
] as const;
