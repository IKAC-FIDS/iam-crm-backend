import { BadRequestException, ConflictException } from '@nestjs/common';

export function normalizeCompanyNationalId(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('شناسه ملی شرکت باید ۱۱ رقم باشد');
  const normalized = value.replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit))).replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).trim();
  if (!/^\d{11}$/.test(normalized)) throw new BadRequestException('شناسه ملی شرکت باید ۱۱ رقم باشد');
  return normalized;
}

export function duplicateCompanyNationalId(): never {
  throw new ConflictException({ code: 'COMPANY_NATIONAL_ID_EXISTS', message: 'شرکتی با این شناسه ملی قبلاً در این سازمان ثبت شده است.', field: 'nationalId' });
}

export function rethrowCompanyNationalIdConflict(error: unknown): never {
  const known = error as { code?: string; meta?: { target?: unknown } } | null;
  const target = known?.meta?.target;
  if (known?.code === 'P2002' && (Array.isArray(target) ? target.includes('nationalId') : typeof target === 'string' && target.includes('nationalId'))) duplicateCompanyNationalId();
  throw error;
}
