import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateCompanyDto } from '../src/companies/dto/create-company.dto';
import { UpdateCompanyDto } from '../src/companies/dto/update-company.dto';

describe('Company national ID validation', () => {
  it('requires an 11-digit national ID when creating a company', async () => {
    const missing = await validate(plainToInstance(CreateCompanyDto, { legalName: 'شرکت نمونه' }));
    const malformed = await validate(plainToInstance(CreateCompanyDto, { legalName: 'شرکت نمونه', nationalId: '123' }));
    const valid = await validate(plainToInstance(CreateCompanyDto, { legalName: 'شرکت نمونه', nationalId: '10101234567' }));

    expect(missing.some((error) => error.property === 'nationalId')).toBe(true);
    expect(malformed.some((error) => error.property === 'nationalId')).toBe(true);
    expect(valid.some((error) => error.property === 'nationalId')).toBe(false);
  });

  it('normalizes Persian digits and keeps the field optional for legacy updates', async () => {
    const createDto = plainToInstance(CreateCompanyDto, { legalName: 'شرکت نمونه', nationalId: '۱۰۱۰۱۲۳۴۵۶۷' });
    const updateErrors = await validate(plainToInstance(UpdateCompanyDto, { legalName: 'شرکت قدیمی' }));

    expect(createDto.nationalId).toBe('10101234567');
    expect((await validate(createDto)).some((error) => error.property === 'nationalId')).toBe(false);
    expect(updateErrors.some((error) => error.property === 'nationalId')).toBe(false);
  });
});
