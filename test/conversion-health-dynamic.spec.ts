import { ConversionHealthService } from '../src/reports/conversion-health.service';
import { tenantUser } from './helpers/tenant-user';
import { UserRole } from '@prisma/client';

describe('dynamic conversion health', () => {
  it('uses configured stage names and semantic terminal types rather than legacy codes', async () => {
    const prisma = {
      pipelineStage: { findMany: jest.fn().mockResolvedValue([
        { id: 'custom-entry', code: 'MY_ENTRY', label: 'ورودی اختصاصی' },
        { id: 'custom-won', code: 'SIGNED', label: 'قطعی' },
      ]) },
      opportunity: { findMany: jest.fn().mockResolvedValue([{
        id: 'opp', createdAt: new Date('2026-10-01'), wonAt: new Date('2026-10-10'), lostAt: null,
        estimatedValue: 100, owner: null,
        stage: { code: 'SIGNED', label: 'قطعی', terminalType: 'WON', isTerminal: true },
        stageHistories: [{ changedAt: new Date('2026-10-01'), fromStage: null,
          toStage: { code: 'MY_ENTRY', terminalType: null } }],
      }]) },
    };
    const user = tenantUser({ userId: 'admin', email: 'admin@example.com', role: UserRole.ADMIN, organizationId: 'org' });
    const result = await new ConversionHealthService(prisma as any).report({
      startDate: '2026-10-01', endDate: '2026-10-31', teams: ['my-team'],
    }, user);
    expect(result.summary.won).toBe(1);
    expect(result.milestones.map((m) => m.label)).toEqual(['ورودی اختصاصی', 'قطعی']);
    expect(prisma.opportunity.findMany.mock.calls[0][0].where.AND).toContainEqual({
      createdAt: { gte: new Date('2026-10-01'), lte: new Date('2026-10-31T23:59:59.999Z') },
    });
  });
});
