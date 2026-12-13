import 'reflect-metadata';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { CurrentUserPayload } from '../src/common/decorators/current-user.decorator';
import { LeadBankController } from '../src/lead-bank/lead-bank.controller';
import { ConvertLeadBankDto, SaveLeadBankDto, UpdateLeadBankDto } from '../src/lead-bank/lead-bank.dto';
import { LeadBankService } from '../src/lead-bank/lead-bank.service';
import { normalizeLeadDuplicateName, normalizeLeadName, registryCompanyInput } from '../src/lead-bank/lead-bank.util';

const user: CurrentUserPayload = { userId: 'actor', role: 'ADMIN', email: 'test@example.test', tenantContext: {
  tenantId: 'org-a', organizationId: 'org-a', userId: 'actor', membershipId: 'membership', tenantRole: 'ADMIN', permissions: [], platformAdmin: false, membershipStatus: 'active', resolutionSource: 'token-session',
} };
const row = { id: 'lead', organizationId: 'org-a', legalName: 'نام اولیه', nationalId: null, industryId: 'industry', revision: 1, status: 'READY', companyId: null };
const convert = { expectedRevision: 1, nationalId: '01012345678', industryId: 'industry', ownerId: 'owner', acceptedRegistryLegalName: 'نام ثبتی' };
function fixture() {
  const tx = { team: { findFirst: jest.fn().mockResolvedValue({ id: 'team' }) }, $queryRaw: jest.fn().mockResolvedValue([{ nameExists: false, nationalIdExists: false }]), leadBankEntry: { create: jest.fn().mockResolvedValue({ ...row }), updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn().mockResolvedValue({}) }, user: { findFirst: jest.fn().mockResolvedValue({ id: 'owner' }) } };
  const prisma = { $transaction: jest.fn().mockImplementation(callback => callback(tx)), leadBankEntry: { findFirst: jest.fn().mockResolvedValue({ ...row }) }, industry: { findUnique: jest.fn().mockResolvedValue({ id: 'industry' }) }, company: { findFirst: jest.fn().mockResolvedValue(null) } };
  const registry = { lookup: jest.fn().mockResolvedValue({ nationalId: convert.nationalId, legalName: 'نام ثبتی', communications: [], people: [], licenses: [] }) };
  const companies = { create: jest.fn(async (_input, _user, lifecycle) => { await lifecycle.before(tx); await lifecycle.after(tx, 'new-company'); return { id: 'new-company' }; }) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new LeadBankService(prisma as never, audit as never, companies as never, registry as never);
  return { service, prisma, tx, registry, companies, audit };
}

describe('Lead bank', () => {
  it('normalizes Arabic/Persian characters and zero-width spacing for searching', () => {
    expect(normalizeLeadName('  شركت\u200cكيان  ')).toBe('شرکت کیان');
  });
  it('requires name, national ID and industry for new leads', async () => {
    const errors = await validate(plainToInstance(SaveLeadBankDto, {}));
    expect(errors.map(e => e.property)).toEqual(expect.arrayContaining(['legalName', 'nationalId', 'industryId']));
    expect(() => plainToInstance(SaveLeadBankDto, { legalName: 'سرنخ', nationalId: null })).toThrow(BadRequestException);
    const blankName = await validate(plainToInstance(SaveLeadBankDto, { legalName: '  ', nationalId: '01012345678' }));
    expect(blankName.some(e => e.property === 'legalName')).toBe(true);
  });
  it('preserves the ability to edit legacy leads with no national ID', async () => {
    const errors = await validate(plainToInstance(UpdateLeadBankDto, { legalName: 'سرنخ', nationalId: null, expectedRevision: 1, industryId: 'a54ae777-d253-4b5b-93bb-c7c472e1dac8' }));
    expect(errors).toHaveLength(0);
  });
  it('normalizes duplicate-name spacing, digits, Arabic letters and company prefix without fuzzy matching', () => {
    expect(normalizeLeadDuplicateName(' شركت كيان\u200c۲ ')).toBe(normalizeLeadDuplicateName('کیان 2'));
    expect(normalizeLeadDuplicateName('بیمه اتکایی امین')).not.toBe(normalizeLeadDuplicateName('بیمه اتکایی سامان'));
  });
  it.each([{ nameExists: true, nationalIdExists: false }, { nameExists: false, nationalIdExists: true }])('rejects new leads matching an existing name or ID: %p', async duplicates => {
    const f = fixture(); f.tx.$queryRaw.mockResolvedValue([duplicates]);
    await expect(f.service.create({ legalName: 'شرکت نمونه', nationalId: convert.nationalId, industryId: 'industry' }, user)).rejects.toThrow(ConflictException);
    expect(f.tx.leadBankEntry.create).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
    expect(f.tx.$queryRaw.mock.calls[0].slice(1)).toEqual(['org-a', 'org-a', 'نمونه', convert.nationalId]);
    const sql = f.tx.$queryRaw.mock.calls[0][0].join('');
    expect(sql).toContain('FROM companies'); expect(sql).toContain('FROM lead_bank_entries');
    expect(sql).not.toContain('archivedAt'); expect(sql).not.toContain('status =');
  });
  it('creates only after serializable duplicate checks and normalizes national-ID digits', async () => {
    const f = fixture();
    await f.service.create({ legalName: ' شرکت نمونه ', nationalId: '۰۱۰۱۲۳۴۵۶۷۸', industryId: 'industry' }, user);
    expect(f.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
    expect(f.tx.leadBankEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({ legalName: 'شرکت نمونه', nationalId: '01012345678', organizationId: 'org-a' }) });
  });
  it('returns a safe conflict on a simultaneous registration serialization failure', async () => {
    const f = fixture(); f.prisma.$transaction.mockRejectedValue({ code: 'P2034' });
    await expect(f.service.create({ legalName: 'نمونه', nationalId: convert.nationalId, industryId: 'industry' }, user)).rejects.toThrow(ConflictException);
  });
  it('requires national ID and owner on conversion and preserves leading zeros', async () => {
    const dto = plainToInstance(ConvertLeadBankDto, { ...convert, nationalId: '۰۱۰۱۲۳۴۵۶۷۸', ownerId: undefined });
    expect(dto.nationalId).toBe('01012345678');
    expect((await validate(dto)).some(e => e.property === 'ownerId')).toBe(true);
    expect(() => plainToInstance(ConvertLeadBankDto, { nationalId: '' })).toThrow(BadRequestException);
  });
  it('rejects mismatched registry identity and copies only supported registry fields', () => {
    const result = { nationalId: convert.nationalId, legalName: 'ثبتی', communications: [], people: [], licenses: [], centralPhone: 'invalid' };
    const input = registryCompanyInput(result, convert.nationalId, 'owner', 'industry');
    expect(input).toMatchObject({ legalName: 'ثبتی', ownerId: 'owner', nationalId: convert.nationalId });
    expect(input.centralPhone).toBeUndefined();
    expect(() => registryCompanyInput({ ...result, nationalId: '11111111111' }, convert.nationalId, 'owner', 'industry')).toThrow(BadRequestException);
  });
  it('does not expose or convert a lead outside the active tenant', async () => {
    const f = fixture(); f.prisma.leadBankEntry.findFirst.mockResolvedValue(null);
    await expect(f.service.convert('foreign', convert, user)).rejects.toThrow(NotFoundException);
    expect(f.prisma.leadBankEntry.findFirst).toHaveBeenCalledWith({ where: { id: 'foreign', organizationId: 'org-a' } });
    expect(f.registry.lookup).not.toHaveBeenCalled(); expect(f.companies.create).not.toHaveBeenCalled();
  });
  it('never creates a company when registry lookup fails', async () => {
    const f = fixture(); f.registry.lookup.mockRejectedValue(new Error('provider unavailable'));
    await expect(f.service.convert('lead', convert, user)).rejects.toThrow('provider unavailable');
    expect(f.companies.create).not.toHaveBeenCalled();
  });
  it('blocks existing active or archived companies instead of reassigning them', async () => {
    const f = fixture(); f.prisma.company.findFirst.mockResolvedValue({ id: 'existing' });
    await expect(f.service.convert('lead', convert, user)).rejects.toThrow(ConflictException);
    expect(f.prisma.company.findFirst).toHaveBeenCalledWith({ where: { organizationId: 'org-a', nationalId: convert.nationalId }, select: { id: true } });
    expect(f.companies.create).not.toHaveBeenCalled();
  });
  it('claims the revision and marks conversion inside the company creation transaction', async () => {
    const f = fixture();
    await expect(f.service.convert('lead', convert, user)).resolves.toEqual({ companyId: 'new-company', alreadyConverted: false });
    expect(f.tx.leadBankEntry.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'lead', organizationId: 'org-a', status: 'READY', revision: 1 } }));
    expect(f.tx.leadBankEntry.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'CONVERTED', legalName: 'نام ثبتی', normalizedName: 'نام ثبتی', companyId: 'new-company', convertedById: 'actor' }) }));
    expect(f.audit.record.mock.calls[0][1]).toBe(f.tx);
    expect(f.tx.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ principalType: 'INTERNAL', isActive: true, organizationMemberships: { some: { organizationId: 'org-a', status: 'ACTIVE' } } }) }));
  });
  it('requires explicit acceptance of the exact registry name when names differ', async () => {
    const f = fixture();
    await expect(f.service.convert('lead', { ...convert, acceptedRegistryLegalName: undefined }, user)).rejects.toThrow(ConflictException);
    expect(f.companies.create).not.toHaveBeenCalled();
    expect(f.tx.leadBankEntry.update).not.toHaveBeenCalled();
  });
  it('rejects a stale acceptance if the provider name changes', async () => {
    const f = fixture();
    await expect(f.service.convert('lead', { ...convert, acceptedRegistryLegalName: 'نام قبلی استعلام' }, user)).rejects.toThrow(ConflictException);
    expect(f.companies.create).not.toHaveBeenCalled();
  });
  it('does not require replacement acceptance for equivalent names', async () => {
    const f = fixture();
    f.prisma.leadBankEntry.findFirst.mockResolvedValue({ ...row, legalName: ' نام ثبتی ' });
    await expect(f.service.convert('lead', { ...convert, acceptedRegistryLegalName: undefined }, user)).resolves.toMatchObject({ companyId: 'new-company' });
  });
  it('rejects a lost conversion claim before marking the lead converted', async () => {
    const f = fixture(); f.tx.leadBankEntry.updateMany.mockResolvedValue({ count: 0 });
    await expect(f.service.convert('lead', convert, user)).rejects.toThrow(ConflictException);
    expect(f.tx.leadBankEntry.update).not.toHaveBeenCalled(); expect(f.audit.record).not.toHaveBeenCalled();
  });
  it('rejects an inactive or external owner', async () => {
    const f = fixture(); f.tx.user.findFirst.mockResolvedValue(null);
    await expect(f.service.convert('lead', convert, user)).rejects.toThrow(BadRequestException);
    expect(f.tx.leadBankEntry.update).not.toHaveBeenCalled();
  });
  it('replays a committed conversion without creating or changing ownership again', async () => {
    const f = fixture(); f.prisma.leadBankEntry.findFirst.mockResolvedValue({ ...row, nationalId: convert.nationalId, status: 'CONVERTED', companyId: 'existing' });
    await expect(f.service.convert('lead', convert, user)).resolves.toEqual({ companyId: 'existing', alreadyConverted: true });
    expect(f.registry.lookup).not.toHaveBeenCalled(); expect(f.companies.create).not.toHaveBeenCalled();
  });
  it('uses a distinct role-grantable conversion permission, not an ADMIN-only endpoint', () => {
    const permissions = Reflect.getMetadata('permissions', LeadBankController.prototype.convert);
    expect(JSON.stringify(permissions)).toContain('library:lead-bank:convert');
    expect(JSON.stringify(permissions)).toContain('library:lead-bank:view');
  });
  it('resolves self assignment only to the acting user', async () => {
    const f = fixture();
    await expect(f.service.convert('lead', { ...convert, assignmentScope: 'SELF', ownerId: user.userId }, user)).resolves.toMatchObject({ companyId: 'new-company' });
    expect(f.companies.create.mock.calls[0][0]).toMatchObject({ ownerId: user.userId });
    const invalid = fixture();
    await expect(invalid.service.convert('lead', { ...convert, assignmentScope: 'SELF' }, user)).rejects.toThrow(BadRequestException);
    expect(invalid.companies.create).not.toHaveBeenCalled();
  });
  it('requires a team for team assignment and disallows one for organization assignment', async () => {
    const f = fixture();
    await expect(f.service.convert('lead', { ...convert, assignmentScope: 'TEAM' }, user)).rejects.toThrow(BadRequestException);
    await expect(f.service.convert('lead', { ...convert, assignmentScope: 'ORGANIZATION', teamId: 'team' }, user)).rejects.toThrow(BadRequestException);
    expect(f.registry.lookup).not.toHaveBeenCalled();
  });
  it('validates active team and tenant membership before assigning a company', async () => {
    const f = fixture();
    await f.service.convert('lead', { ...convert, assignmentScope: 'TEAM', teamId: 'team' }, user);
    expect(f.tx.team.findFirst).toHaveBeenCalledWith({ where: { id: 'team', organizationId: 'org-a', isActive: true }, select: { id: true } });
    expect(f.tx.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationMemberships: { some: { organizationId: 'org-a', status: 'ACTIVE', teamId: 'team' } } }) }));
  });
  it('rejects inactive/foreign teams and users outside the selected team', async () => {
    const inactive = fixture(); inactive.tx.team.findFirst.mockResolvedValue(null);
    await expect(inactive.service.convert('lead', { ...convert, assignmentScope: 'TEAM', teamId: 'foreign-team' }, user)).rejects.toThrow(BadRequestException);
    expect(inactive.tx.leadBankEntry.update).not.toHaveBeenCalled();
    const nonmember = fixture(); nonmember.tx.user.findFirst.mockResolvedValue(null);
    await expect(nonmember.service.convert('lead', { ...convert, assignmentScope: 'TEAM', teamId: 'team' }, user)).rejects.toThrow(BadRequestException);
    expect(nonmember.tx.leadBankEntry.update).not.toHaveBeenCalled();
  });
});

describe('lead bank from company', () => {
  const eligible = { legalName: 'نمونه', nationalId: null, industryId: 'industry', engagementStatus: 'NEEDS_ACTION' };
  function setup(company: unknown, existing = false) {
    const f = fixture();
    const findFirst = jest.fn().mockResolvedValue(company);
    Object.assign(f.tx, { company: { findFirst } });
    Object.assign(f.tx.leadBankEntry, { findFirst: jest.fn().mockResolvedValue(existing ? row : null) });
    return { ...f, findFirst };
  }
  it('copies a scoped active company to the bank without recreating it', async () => {
    const f = setup(eligible);
    await expect(f.service.fromCompany('c', user)).resolves.toMatchObject({ sourceCompanyId: 'c' });
    expect(f.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'c', organizationId: 'org-a', archivedAt: null } }));
    expect(f.tx.leadBankEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({ importKey: 'company:c', industryId: 'industry', organizationId: 'org-a' }) });
    expect(f.audit.record).toHaveBeenCalled();
    expect(f.companies.create).not.toHaveBeenCalled();
  });
  it.each([
    [null, false, NotFoundException],
    [{ ...eligible, industryId: null }, false, BadRequestException],
    [{ ...eligible, engagementStatus: 'OTHER' }, false, BadRequestException],
    [eligible, true, ConflictException],
  ] as const)('rejects invalid source %p duplicate %p', async (company, duplicate, error) => {
    const f = setup(company, duplicate);
    await expect(f.service.fromCompany('c', user)).rejects.toThrow(error);
    expect(f.tx.leadBankEntry.create).not.toHaveBeenCalled();
  });
  const sourceCompanyId = 'c';
  const linkedLead = { ...row, nationalId: convert.nationalId, importKey: 'company:' + sourceCompanyId };
  const existingCompany = {
    legalName: row.legalName, nationalId: convert.nationalId, ownerId: 'old-owner', industryId: 'industry',
  };
  const authorized = {
    ...user, tenantContext: { ...user.tenantContext!, permissions: ['company:change-owner', 'company:update'] },
  };
  function linkedFixture(company: typeof existingCompany | null = existingCompany) {
    const f = fixture();
    f.prisma.leadBankEntry.findFirst.mockResolvedValue(linkedLead);
    const companyRepo = {
      findFirst: jest.fn().mockResolvedValue(company),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    Object.assign(f.tx, {
      company: companyRepo, industry: { findUnique: jest.fn().mockResolvedValue({ name: 'صنعت نمونه' }) },
    });
    const leadRepo = { findUniqueOrThrow: jest.fn().mockResolvedValue(linkedLead) };
    Object.assign(f.tx.leadBankEntry, leadRepo);
    return { ...f, companyRepo, leadRepo };
  }
  it('edits the linked lead while excluding only its source company from ID validation', async () => {
    const f = linkedFixture();
    await expect(f.service.update('lead', { ...convert, legalName: 'نام ویرایش‌شده' }, user)).resolves.toEqual(linkedLead);
    expect(f.prisma.company.findFirst).toHaveBeenCalledWith({
      where: { organizationId: 'org-a', nationalId: convert.nationalId, id: { not: sourceCompanyId } },
      select: { id: true },
    });
    expect(f.companyRepo.updateMany).not.toHaveBeenCalled();
  });
  it('allows the same registry lookup as a regular lead', async () => {
    const f = linkedFixture();
    await f.service.lookup('lead', convert.nationalId, user);
    expect(f.registry.lookup).toHaveBeenCalledWith(convert.nationalId, 'org-a');
  });
  it('transfers the original company and finalizes the lead in the same transaction', async () => {
    const f = linkedFixture();
    await expect(f.service.convert('lead', convert, authorized)).resolves.toEqual({ companyId: sourceCompanyId, alreadyConverted: false });
    expect(f.companies.create).not.toHaveBeenCalled();
    expect(f.companyRepo.updateMany).toHaveBeenCalledWith({
      where: { id: sourceCompanyId, organizationId: 'org-a', archivedAt: null },
      data: expect.objectContaining({ ownerId: convert.ownerId, legalName: convert.acceptedRegistryLegalName, industryId: convert.industryId }),
    });
    expect(f.tx.leadBankEntry.update).toHaveBeenCalledWith({
      where: { id: 'lead' },
      data: expect.objectContaining({ status: 'CONVERTED', companyId: sourceCompanyId }),
    });
    expect(f.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
  });
  it('rejects ownership changes on linked companies without the existing company permission', async () => {
    const f = linkedFixture();
    await expect(f.service.convert('lead', convert, user)).rejects.toThrow(ForbiddenException);
    expect(f.companyRepo.updateMany).not.toHaveBeenCalled();
    expect(f.tx.leadBankEntry.update).not.toHaveBeenCalled();
  });
  it('rejects a different registered identity for the linked company', async () => {
    const f = linkedFixture({ ...existingCompany, nationalId: '11111111111' });
    await expect(f.service.convert('lead', convert, authorized)).rejects.toThrow(ConflictException);
    expect(f.companyRepo.updateMany).not.toHaveBeenCalled();
  });
  it('rejects a missing or archived source company instead of replacing it', async () => {
    const f = linkedFixture(null);
    await expect(f.service.convert('lead', convert, authorized)).rejects.toThrow(NotFoundException);
    expect(f.companies.create).not.toHaveBeenCalled();
  });
});
