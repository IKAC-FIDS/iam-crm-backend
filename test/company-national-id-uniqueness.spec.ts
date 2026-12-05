import { BadRequestException, ConflictException } from '@nestjs/common';
import { normalizeCompanyNationalId, rethrowCompanyNationalIdConflict } from '../src/companies/company-national-id.util';

describe('Company national ID uniqueness policy', () => {
  it('canonicalizes Persian and Arabic digits and preserves leading zeros', () => {
    expect(normalizeCompanyNationalId(' ۰۱۰۱۲۳۴۵۶۷۸ ')).toBe('01012345678');
    expect(normalizeCompanyNationalId('٠١٠١٢٣٤٥٦٧٨')).toBe('01012345678');
  });
  it.each([null, '', '123', 'abc12345678'])('rejects invalid national ID %p', value => {
    expect(() => normalizeCompanyNationalId(value)).toThrow(BadRequestException);
  });
  it('translates concurrent unique violations into a safe field conflict', () => {
    expect.assertions(4);
    for (const target of [['organizationId', 'nationalId'], 'companies_organizationId_nationalId_key']) {
      try { rethrowCompanyNationalIdConflict({ code: 'P2002', meta: { target } }); }
      catch (error) {
        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({ code: 'COMPANY_NATIONAL_ID_EXISTS', field: 'nationalId' });
      }
    }
  });
  it('does not mislabel unrelated unique failures', () => {
    expect.assertions(1);
    const error = { code: 'P2002', meta: { target: ['legalName'] } };
    try { rethrowCompanyNationalIdConflict(error); } catch (caught) { expect(caught).toBe(error); }
  });
});
