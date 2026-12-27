import { Prisma, UserRole } from "@prisma/client";
import { DashboardService } from "../src/dashboard/dashboard.service";
import { AdvancedReportsService } from "../src/reports/advanced-reports.service";
import { ReportingScopeService } from "../src/reports/reporting-scope.service";
import { tenantUser } from "./helpers/tenant-user";

const organizationId = "00000000-0000-4000-8000-000000000001";
const user = tenantUser({
  userId: "user-1",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  organizationId,
});

describe("DashboardService management summary", () => {
  it("partitions the portfolio into active, won, lost and on-hold buckets", async () => {
    const prisma = {
      opportunity: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              estimatedValue: new Prisma.Decimal("100"),
              stage: { isTerminal: false, terminalType: "NONE" },
            },
            {
              estimatedValue: new Prisma.Decimal("200"),
              stage: { isTerminal: true, terminalType: "WON" },
            },
            {
              estimatedValue: new Prisma.Decimal("50"),
              stage: { isTerminal: true, terminalType: "LOST" },
            },
            {
              estimatedValue: new Prisma.Decimal("75"),
              stage: { isTerminal: true, terminalType: "ON_HOLD" },
            },
            {
              estimatedValue: new Prisma.Decimal("25"),
              stage: { isTerminal: true, terminalType: "ON_HOLD" },
            },
          ])
          .mockResolvedValue([]),
      },
    };
    const service = new DashboardService(
      {} as any,
      prisma as any,
      new ReportingScopeService(),
    );

    const result = await service.managementSummary({} as any, user as any);

    expect(result.portfolio.total).toEqual({
      count: 5,
      estimatedValueIrr: "450",
    });
    expect(result.portfolio.active).toEqual({
      count: 1,
      estimatedValueIrr: "100",
      percentage: 20,
    });
    expect(result.portfolio.won).toEqual({
      count: 1,
      estimatedValueIrr: "200",
      percentage: 20,
    });
    expect(result.portfolio.lost).toEqual({
      count: 1,
      estimatedValueIrr: "50",
      percentage: 20,
    });
    expect(result.portfolio.onHold).toEqual({
      count: 2,
      estimatedValueIrr: "100",
      percentage: 40,
    });

    const bucketTotals = (["active", "won", "lost", "onHold"] as const).reduce(
      (sum, key) => ({
        count: sum.count + result.portfolio[key].count,
        value: sum.value.plus(result.portfolio[key].estimatedValueIrr),
      }),
      { count: 0, value: new Prisma.Decimal(0) },
    );
    expect(bucketTotals.count).toBe(result.portfolio.total.count);
    expect(bucketTotals.value.toString()).toBe(
      result.portfolio.total.estimatedValueIrr,
    );
    expect(prisma.opportunity.findMany).toHaveBeenCalledTimes(4);
  });
});

describe("AdvancedReportsService dashboard attention summary", () => {
  it("aligns the default period with the organization calendar and exposes attention counts", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-07-22T12:00:00.000Z"));
    try {
      const prisma = {
        organization: {
          findUnique: jest.fn().mockResolvedValue({ timezone: "UTC" }),
        },
        opportunity: { findMany: jest.fn().mockResolvedValue([]) },
        task: { findMany: jest.fn().mockResolvedValue([]) },
        meeting: {
          findMany: jest.fn().mockResolvedValue([]),
          count: jest.fn().mockResolvedValue(0),
        },
      };
      const service = new AdvancedReportsService(
        prisma as any,
        new ReportingScopeService(),
      );

      const result = await service.dashboard({} as any, user as any);

      expect(result.period).toEqual({
        startDate: "2026-06-22T00:00:00.000Z",
        endDate: "2026-07-22T12:00:00.000Z",
      });
      expect(result.attention).toEqual({
        counts: {
          overdueOpportunities: 0,
          overdueTasks: 0,
          pastScheduledMeetings: 0,
        },
        overdueOpportunities: [],
        overdueTasks: [],
        pastScheduledMeetings: [],
      });
    } finally {
      jest.useRealTimers();
    }
  });
});
