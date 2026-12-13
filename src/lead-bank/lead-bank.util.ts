import { BadRequestException } from '@nestjs/common';
import type { CompanyRegistryLookupResult } from '../companies/company-registry-lookup.service';
import type { CreateCompanyDto } from '../companies/dto/create-company.dto';
import { normalizeCompanyNationalId } from '../companies/company-national-id.util';

export const LEAD_COMPANY_IMPORT_PREFIX = 'company:';

export function linkedLeadCompanyId(importKey?: string | null) {
  return importKey?.startsWith(LEAD_COMPANY_IMPORT_PREFIX)
    ? importKey.slice(LEAD_COMPANY_IMPORT_PREFIX.length) || null
    : null;
}

export function normalizeLeadName(value: string) {
  return value.normalize('NFKC').replace(/ي/g, 'ی').replace(/ك/g, 'ک')
    .replace(/(?:\s|\u200c|\u200d|\u200e|\u200f)+/g, ' ').trim().toLowerCase();
}

export function normalizeLeadDuplicateName(value: string) {
  return normalizeLeadName(value)
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[^\p{L}\p{N}]/gu, '').replace(/^شرکت/, '');
}

// Copy only registry-owned fields from the verified lookup result.
export function registryCompanyInput(result: CompanyRegistryLookupResult, nationalId: string, ownerId: string, industryId: string): CreateCompanyDto {
  if (!result.legalName?.trim() || normalizeCompanyNationalId(result.nationalId) !== nationalId) {
    throw new BadRequestException('نتیجه استعلام برای ایجاد شرکت معتبر نیست');
  }
  const phone = result.centralPhone?.replace(/[\s()-]/g, '');
  return {
    legalName: result.legalName.trim(), nationalId, ownerId, industryId,
    brandName: result.brandName,
    registrationNumber: result.registrationNumber,
    economicCode: result.economicCode,
    website: result.website,
    headOfficeCity: result.headOfficeCity,
    headOfficeAddress: result.headOfficeAddress,
    ...(phone && /^\+?\d{5,20}$/.test(phone) ? { centralPhone: phone } : {}),
    ...(result.establishmentDate && /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(result.establishmentDate) && !Number.isNaN(Date.parse(result.establishmentDate)) ? { establishmentDate: result.establishmentDate } : {}),
    ...(result.registeredCapital && /^\d{1,22}(\.\d{1,2})?$/.test(result.registeredCapital) ? { registeredCapital: result.registeredCapital } : {}),
    ...(result.activityStatus ? { activityStatus: result.activityStatus } : {}),
  };
}
