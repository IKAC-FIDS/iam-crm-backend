import 'reflect-metadata';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { CurrentUserPayload } from '../src/common/decorators/current-user.decorator';
import { LeadBankController } from '../src/lead-bank/lead-bank.controller';
import { ConvertLeadBankDto, SaveLeadBankDto } from '../src/lead-bank/lead-bank.dto';
import { LeadBankService } from '../src/lead-bank/lead-bank.service';
import { normalizeLeadName, registryCompanyInput } from '../src/lead-bank/lead-bank.util';

const user: CurrentUserPayload = { userId: 'actor', role: 'ADMIN', email: 'test@example.test', tenantContext: {
  tenantId: 'org-a', organizationId: 'org-a', userId: 'actor', membershipId: 'membership', tenantRole: 'ADMIN', permissions: [], platformAdmin: false, membershipStatus: 'active', resolutionSource: 'token-session',
} };
const row = { id: 'lead', organizationId: 'org-a', legalName: 'نام اولیه', nationalId: null, industryId: 'industry', revision: 1, status: 'READY', companyId: null };
const convert = { expectedRevision: 1, nationalId: '01012345678', industryId: 'industry', ownerId: 'owner', acceptedRegistryLegalName: 'نام ثبتی' };
function fixture() {
  const tx = { leadBankEntry: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn().mockResolvedValue({}) }, user: { findFirst: jest.fn().mockResolvedValue({ id: 'owner' }) } };
  const prisma = { leadBankEntry: { findFirst: jest.fn().mockResolvedValue({ ...row }) }, industry: { findUnique: jest.fn().mockResolvedValue({ id: 'industry' }) }, company: { findFirst: jest.fn().mockResolvedValue(null) } };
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
  it('keeps national ID optional for raw leads but requires industry', async () => {
    const errors = await validate(plainToInstance(SaveLeadBankDto, { legalName: 'سرنخ', nationalId: null }));
    expect(errors.map(e => e.property)).toEqual(['industryId']);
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
});
