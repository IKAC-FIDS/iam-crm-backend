import { UserRole } from '@prisma/client';
import { MonthlyPerformanceService, metricComparison } from '../src/reports/monthly-performance.service';
import { persianMonthStart, shiftMonth } from '../src/reports/monthly-period';
import { tenantUser } from './helpers/tenant-user';
import { CurrentUserPayload } from '../src/common/decorators/current-user.decorator';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { MonthlyReportDto } from '../src/reports/dto/monthly-report.dto';

const organizationId = '00000000-0000-4000-8000-000000000001';
const user = tenantUser<CurrentUserPayload>({ userId: 'admin', role: UserRole.ADMIN, email: 'admin@example.com', organizationId });
const company = (id: string) => ({ id, legalName: id, brandName: null, logoObjectKey: 'logo' });
function fixture() {
  const opportunity = (id: string, ownerId: string, companyId: string, amount: number, wonAt: string) => ({
    id, title: id, ownerId, companyId, estimatedValue: amount,
    createdAt: new Date('2026-01-01'), wonAt: new Date(wonAt), lostAt: null,
    company: company(companyId), stage: { terminalType: 'WON', isTerminal: true },
  });
  return {
    organization: { findUnique: jest.fn().mockResolvedValue({ timezone: 'Asia/Tehran' }) },
    user: { findMany: jest.fn().mockResolvedValue(['a', 'b', 'zero'].map((id) => ({
      id, fullName: id, createdAt: new Date('2025-01-01'), avatarObjectKey: null, teamRef: null,
    }))) },
    lookupOption: { findMany: jest.fn().mockResolvedValue([{ code: 'CUSTOM_LETTER', label: 'نامه اختصاصی' }, { code: 'EMAIL', label: 'ایمیل' }]) },
    activity: { findMany: jest.fn().mockResolvedValue([{ id: 'act', userId: 'a', type: 'CUSTOM_LETTER', occurredAt: new Date('2026-05-01') }]) },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    opportunity: { findMany: jest.fn().mockResolvedValue([
      opportunity('old', 'outside', 'old-customer', 90, '2026-02-01'),
      opportunity('a-sale', 'a', 'old-customer', 100, '2026-05-01'),
      opportunity('b-sale', 'b', 'new-customer', 100, '2026-05-02'),
    ]) },
    task: { findMany: jest.fn().mockResolvedValue([{ id: 'task', assignedToId: 'a', createdById: 'b',
      createdAt: new Date('2026-01-01'), completedAt: new Date('2026-05-01'), dueAt: new Date('2026-05-02') }]) },
    meeting: { findMany: jest.fn().mockResolvedValue([]) },
  };
}
describe('monthly performance', () => {
  it('validates year/month inputs and rejects arbitrary date ranges', async () => {
    const invalid = plainToInstance(MonthlyReportDto, { year: '1405', month: '13', startDate: '2026-01-01' });
    const errors = await validate(invalid, { whitelist: true, forbidNonWhitelisted: true });
    expect(errors.map((e) => e.property)).toEqual(expect.arrayContaining(['month', 'startDate']));
    expect(await validate(plainToInstance(MonthlyReportDto, { year: '1405', month: '2' }))).toHaveLength(0);
  });
  it('uses Persian calendar boundaries, Tehran midnight, and year rollover', () => {
    expect(persianMonthStart(1405, 1, 'Asia/Tehran').toISOString()).toBe('2026-03-20T20:30:00.000Z');
    expect(persianMonthStart(1404, 12, 'Asia/Tehran').toISOString()).toBe('2026-02-19T20:30:00.000Z');
    expect(shiftMonth(1405, 1, -1)).toEqual({ year: 1404, month: 12 });
  });
  it('attributes to owners, preserves ties, distinct/new customers and completion date', async () => {
    const prisma = fixture();
    const financial = { ...user, tenantContext: { ...user.tenantContext!, permissions: ['financial:view'] } };
    const report = await new MonthlyPerformanceService(prisma as any).report({ year: 1405, month: 2 }, financial);
    expect(report.summary.values.wonCount).toBe(2);
    expect(report.summary.values.wonValue).toBe(200);
    expect(report.members.find((m) => m.user.id === 'a')!.values.newCustomers).toBe(0);
    expect(report.members.find((m) => m.user.id === 'b')!.values.newCustomers).toBe(1);
    expect(report.leaders.find((l) => l.key === 'wonValue')!.userIds).toEqual(['a', 'b']);
    expect(report.leaders.find((l) => l.key === 'activity:EMAIL')!.userIds).toEqual([]);
    expect(report.summary.values.tasksCompleted).toBe(1);
    expect(report.members[0].customers[0].value).toBe(100);
    expect(report.members[0].historyMonths).toBeGreaterThan(1);
    expect(prisma.opportunity.findMany.mock.calls[0][0].where.organizationId).toBe(organizationId);
  });
  it('redacts amounts and monetary rankings at the API boundary', async () => {
    const report = await new MonthlyPerformanceService(fixture() as any).report({ year: 1405, month: 2 }, user);
    expect(report.summary.values.wonValue).toBeNull();
    expect(report.members[0].customers[0].value).toBeNull();
    expect(report.metrics.some((m) => m.financial)).toBe(false);
    expect(report.leaders.some((m) => m.key === 'wonValue')).toBe(false);
  });
  it('does not divide by zero or manufacture a baseline', () => {
    expect(metricComparison(5, 0)).toEqual({ value: 0, delta: 5, percent: null });
    expect(metricComparison(5, null).delta).toBeNull();
  });
  it('distinguishes multiple sales to one customer from unique customers', async () => {
    const prisma = fixture();
    const rows = await prisma.opportunity.findMany();
    prisma.opportunity.findMany.mockResolvedValue([...rows, { ...rows[1], id: 'a-second-sale' }]);
    const report = await new MonthlyPerformanceService(prisma as any).report({ year: 1405, month: 2, teamId: 'chosen-team' }, user);
    const a = report.members.find((m) => m.user.id === 'a')!;
    expect(a.values.wonCount).toBe(2);
    expect(a.values.customerCount).toBe(1);
    expect(a.customers[0].count).toBe(2);
    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId, teamId: 'chosen-team' }),
    }));
  });
  it('compares a partial current month with the same elapsed interval of the prior month', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-05-01T10:00:00Z'));
    try {
      const report = await new MonthlyPerformanceService(fixture() as any).report({ year: 1405, month: 2 }, user);
      expect(report.period.partial).toBe(true);
      expect(new Date(report.period.previousEnd).getTime() - new Date(report.period.previousStart).getTime())
        .toBe(new Date(report.period.cutoff).getTime() - new Date(report.period.start).getTime());
    } finally { jest.useRealTimers(); }
  });
});
