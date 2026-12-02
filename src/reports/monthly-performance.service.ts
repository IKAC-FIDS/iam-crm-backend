import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { getCurrentOrganizationId } from '../common/tenant/tenant-scope.util';
import { canViewFinancials } from '../common/financial/financial-visibility';
import { MonthlyReportDto } from './dto/monthly-report.dto';
import { persianMonthStart, persianParts, shiftMonth } from './monthly-period';

type Values = Record<string, number | null>;
function indexByActor<T>(rows: T[], actor: (row: T) => string | null) {
  const index = new Map<string, T[]>();
  for (const row of rows) {
    const id = actor(row);
    if (!id) continue;
    const bucket = index.get(id) ?? [];
    bucket.push(row);
    index.set(id, bucket);
  }
  return (ids: string[]) => ids.flatMap((id) => index.get(id) ?? []);
}
export function metricComparison(current: number | null, previous: number | null) {
  return {
    value: previous,
    delta: current === null || previous === null ? null : current - previous,
    percent: current === null || previous === null || previous === 0
      ? null : Math.round((current - previous) / Math.abs(previous) * 1000) / 10,
  };
}

@Injectable()
export class MonthlyPerformanceService {
  constructor(private readonly prisma: PrismaService) {}

  async report(query: MonthlyReportDto, user: CurrentUserPayload) {
    const organizationId = getCurrentOrganizationId(user);
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId }, select: { timezone: true },
    });
    const timezone = organization?.timezone ?? 'UTC';
    const now = new Date();
    const today = persianParts(now, timezone);
    const year = query.year ?? today.year, month = query.month ?? today.month;
    if (year * 12 + month > today.year * 12 + today.month) {
      throw new BadRequestException('گزارش ماه‌های آینده قابل انتخاب نیست');
    }
    const start = persianMonthStart(year, month, timezone);
    const next = shiftMonth(year, month, 1), prev = shiftMonth(year, month, -1);
    const end = persianMonthStart(next.year, next.month, timezone);
    const previousStart = persianMonthStart(prev.year, prev.month, timezone);
    const partial = now < end;
    const cutoff = partial ? now : end;
    const previousEnd = partial
      ? new Date(Math.min(start.getTime(), previousStart.getTime() + now.getTime() - start.getTime()))
      : start;
    const financialVisible = canViewFinancials(user);
    const users = await this.prisma.user.findMany({
      where: { organizationId, isActive: true, ...(query.teamId ? { teamId: query.teamId } : {}) },
      select: { id: true, fullName: true, avatarObjectKey: true, createdAt: true,
        teamRef: { select: { id: true, name: true } } },
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
    });
    const ids = users.map((u) => u.id);
    const [activityTypes, activities, companies, opportunities, tasks, meetings] = await Promise.all([
      this.prisma.lookupOption.findMany({ where: { group: 'activity-types', isActive: true },
        select: { code: true, label: true }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] }),
      this.prisma.activity.findMany({ where: { userId: { in: ids }, user: { organizationId },
        occurredAt: { lt: cutoff }, type: { not: 'STAGE_CHANGE' } },
        select: { id: true, userId: true, type: true, occurredAt: true } }),
      this.prisma.auditLog.findMany({ where: { organizationId, actorId: { in: ids },
        action: 'company.created', createdAt: { lt: cutoff } },
        select: { actorId: true, entityId: true, createdAt: true } }),
      // All owners are needed to identify a company's first-ever successful sale.
      this.prisma.opportunity.findMany({ where: { organizationId, createdAt: { lt: cutoff } },
        select: { id: true, title: true, ownerId: true, companyId: true, createdAt: true,
          estimatedValue: true, wonAt: true, lostAt: true,
          stage: { select: { terminalType: true, isTerminal: true } },
          company: { select: { id: true, brandName: true, legalName: true, logoObjectKey: true } } } }),
      this.prisma.task.findMany({ where: { organizationId, createdAt: { lt: cutoff },
        OR: [{ createdById: { in: ids } }, { assignedToId: { in: ids } }] },
        select: { id: true, createdById: true, assignedToId: true, createdAt: true, completedAt: true, dueAt: true } }),
      this.prisma.meeting.findMany({ where: { organizationId, organizerId: { in: ids }, startAt: { lt: cutoff } },
        select: { id: true, organizerId: true, startAt: true, status: true } }),
    ]);
    const successful = opportunities.filter((o) => o.wonAt && o.stage.terminalType === 'WON');
    const firstSale = new Map<string, Date>();
    for (const o of successful) {
      if (!firstSale.has(o.companyId) || o.wonAt! < firstSale.get(o.companyId)!) firstSale.set(o.companyId, o.wonAt!);
    }
    const metrics = [
      ...activityTypes.map((a) => ({ key: `activity:${a.code}`, label: a.label, financial: false })),
      ...[
        ['activities', 'کل فعالیت‌ها'], ['companiesCreated', 'شرکت ثبت‌شده'],
        ['meetings', 'جلسات برگزارشده'], ['tasksCreated', 'کار ایجادشده'],
        ['tasksCompleted', 'کار انجام‌شده'], ['opportunitiesCreated', 'فرصت ایجادشده'],
        ['activeCreatedCount', 'فعال‌های ایجادشده در ماه'], ['activeCreatedValue', 'ارزش فعال‌های ایجادشده'],
        ['wonCount', 'تعداد فروش'], ['customerCount', 'مشتری خریدار یکتا'],
        ['newCustomers', 'مشتری جدید'], ['lostCount', 'فرصت ازدست‌رفته'],
        ['winRate', 'نرخ موفقیت'], ['onTimeRate', 'انجام به‌موقع کارها'],
        ['wonValue', 'مبلغ فروش'], ['averageSale', 'متوسط مبلغ فروش'],
      ].map(([key, label]) => ({ key, label, financial: ['wonValue', 'averageSale', 'activeCreatedValue'].includes(key) })),
    ].filter((m) => !m.financial || financialVisible);
    const inside = (date: Date | null, from: Date, to: Date) => Boolean(date && date >= from && date < to);
    const opportunitiesFor = indexByActor(opportunities, (o) => o.ownerId);
    const activitiesFor = indexByActor(activities, (a) => a.userId);
    const companiesFor = indexByActor(companies, (c) => c.actorId);
    const createdTasksFor = indexByActor(tasks, (t) => t.createdById);
    const assignedTasksFor = indexByActor(tasks, (t) => t.assignedToId);
    const meetingsFor = indexByActor(meetings, (m) => m.organizerId);
    const valueCache = new Map<string, Values>();
    const calculate = (memberIds: string[], from: Date, to: Date): Values => {
      const cacheKey = `${memberIds.join(',')}:${from.getTime()}:${to.getTime()}`;
      const cached = valueCache.get(cacheKey);
      if (cached) return cached;
      const owned = opportunitiesFor(memberIds);
      const activeCreated = owned.filter((o) =>
        inside(o.createdAt, from, to) && !o.stage.isTerminal && o.stage.terminalType === null);
      const won = owned.filter((o) => o.stage.terminalType === 'WON' && inside(o.wonAt, from, to));
      const lost = owned.filter((o) =>
        o.stage.terminalType === 'LOST' && inside(o.lostAt, from, to));
      const acts = activitiesFor(memberIds).filter((a) => inside(a.occurredAt, from, to));
      const validCodes = new Set(activityTypes.map((a) => a.code));
      const completed = assignedTasksFor(memberIds).filter((t) => inside(t.completedAt, from, to));
      const due = completed.filter((t) => t.dueAt);
      const value = won.reduce((sum, o) => sum.plus(o.estimatedValue ?? 0), new Prisma.Decimal(0)).toNumber();
      const result: Values = {
        ...Object.fromEntries(activityTypes.map((a) => [`activity:${a.code}`, acts.filter((row) => row.type === a.code).length])),
        activities: acts.filter((a) => validCodes.has(a.type)).length,
        companiesCreated: new Set(companiesFor(memberIds).filter((c) => inside(c.createdAt, from, to)).map((c) => c.entityId).filter(Boolean)).size,
        meetings: meetingsFor(memberIds).filter((m) => m.status === 'COMPLETED' && inside(m.startAt, from, to)).length,
        tasksCreated: createdTasksFor(memberIds).filter((t) => inside(t.createdAt, from, to)).length,
        tasksCompleted: completed.length,
        opportunitiesCreated: owned.filter((o) => inside(o.createdAt, from, to)).length,
        activeCreatedCount: activeCreated.length,
        activeCreatedValue: financialVisible ? activeCreated.reduce((sum, o) => sum.plus(o.estimatedValue ?? 0), new Prisma.Decimal(0)).toNumber() : null,
        wonCount: won.length, lostCount: lost.length,
        customerCount: new Set(won.map((o) => o.companyId)).size,
        newCustomers: new Set(won.filter((o) => inside(firstSale.get(o.companyId) ?? null, from, to)).map((o) => o.companyId)).size,
        wonValue: financialVisible ? value : null,
        averageSale: financialVisible ? (won.length ? value / won.length : 0) : null,
        winRate: won.length + lost.length ? won.length / (won.length + lost.length) * 100 : null,
        onTimeRate: due.length ? due.filter((t) => t.completedAt! <= t.dueAt!).length / due.length * 100 : null,
      };
      valueCache.set(cacheKey, result);
      return result;
    };
    const eventDates = [
      ...activities.map((a) => a.occurredAt), ...companies.map((c) => c.createdAt),
      ...opportunities.filter((o) => o.ownerId && ids.includes(o.ownerId)).map((o) => o.createdAt),
      ...tasks.map((t) => t.createdAt), ...meetings.map((m) => m.startAt),
    ];
    const earliest = eventDates.reduce((earliest, d) => d < earliest ? d : earliest, start);
    const first = persianParts(earliest, timezone);
    const historicalRanges: Array<{ start: Date; end: Date; year: number; month: number }> = [];
    for (let p = { year: first.year, month: first.month }; p.year * 12 + p.month < year * 12 + month; p = shiftMonth(p.year, p.month, 1)) {
      const n = shiftMonth(p.year, p.month, 1);
      historicalRanges.push({ ...p, start: persianMonthStart(p.year, p.month, timezone), end: persianMonthStart(n.year, n.month, timezone) });
    }
    const build = (memberIds: string[], joined?: Date) => {
      const eligible = historicalRanges.filter((r) => !joined || r.start >= joined);
      const historical = eligible.map((r) => calculate(memberIds, r.start, r.end));
      const pooled = eligible.length ? calculate(memberIds, eligible[0].start, start) : null;
      const values = calculate(memberIds, start, cutoff);
      const previous = calculate(memberIds, previousStart, previousEnd);
      const previousFull = calculate(memberIds, previousStart, start);
      const average = Object.fromEntries(metrics.map((m) => {
        const samples = historical.map((h) => h[m.key]).filter((v): v is number => v !== null);
        // Rates use the pooled numerator/denominator rather than an average of percentages.
        return [m.key, ['winRate', 'onTimeRate', 'averageSale'].includes(m.key) ? pooled?.[m.key] ?? null
          : samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : null];
      }));
      return { values, previous, previousFull, average, historyMonths: eligible.length,
        comparisons: Object.fromEntries(metrics.map((m) => [m.key, {
          previous: metricComparison(values[m.key], previous[m.key]),
          average: metricComparison(values[m.key], average[m.key]),
        }])) };
    };
    const members = users.filter((u) => u.createdAt < cutoff).map((u) => {
      const won = successful.filter((o) => o.ownerId === u.id && inside(o.wonAt, start, cutoff));
      const customerIds = [...new Set(won.map((o) => o.companyId))];
      return { user: u, ...build([u.id], u.createdAt), customers: customerIds.map((id) => {
        const rows = won.filter((o) => o.companyId === id);
        return { ...rows[0].company, count: rows.length, isNew: inside(firstSale.get(id) ?? null, start, cutoff),
          value: financialVisible ? rows.reduce((sum, o) => sum.plus(o.estimatedValue ?? 0), new Prisma.Decimal(0)).toNumber() : null,
          opportunities: rows.map((o) => ({ id: o.id, title: o.title })) };
      }), evidence: {
        ...Object.fromEntries(activityTypes.map((a) => [`activity:${a.code}`,
          activities.filter((row) => row.userId === u.id && row.type === a.code && inside(row.occurredAt, start, cutoff))
            .map((row) => ({ id: row.id, label: a.label, href: `/activities?activityId=${row.id}` }))])),
        activities: activities.filter((a) => a.userId === u.id && activityTypes.some((t) => t.code === a.type) && inside(a.occurredAt, start, cutoff))
          .map((a) => ({ id: a.id, label: activityTypes.find((t) => t.code === a.type)!.label, href: `/activities?activityId=${a.id}` })),
        companiesCreated: companies.filter((c) => c.actorId === u.id && c.entityId && inside(c.createdAt, start, cutoff))
          .map((c) => ({ id: c.entityId!, label: 'شرکت ثبت‌شده', href: `/companies/${c.entityId}` })),
        meetings: meetings.filter((m) => m.organizerId === u.id && m.status === 'COMPLETED' && inside(m.startAt, start, cutoff))
          .map((m) => ({ id: m.id, label: 'جلسه برگزارشده', href: `/meetings/${m.id}` })),
        tasksCreated: tasks.filter((t) => t.createdById === u.id && inside(t.createdAt, start, cutoff))
          .map((t) => ({ id: t.id, label: 'کار ایجادشده', href: `/tasks/${t.id}` })),
        tasksCompleted: tasks.filter((t) => t.assignedToId === u.id && inside(t.completedAt, start, cutoff))
          .map((t) => ({ id: t.id, label: 'کار انجام‌شده', href: `/tasks/${t.id}` })),
        opportunitiesCreated: opportunities.filter((o) => o.ownerId === u.id && inside(o.createdAt, start, cutoff))
          .map((o) => ({ id: o.id, label: o.title, href: `/opportunities/${o.id}` })),
        activeCreatedCount: opportunities.filter((o) => o.ownerId === u.id && inside(o.createdAt, start, cutoff) && !o.stage.isTerminal && o.stage.terminalType === null)
          .map((o) => ({ id: o.id, label: o.title, href: `/opportunities/${o.id}` })),
        lostCount: opportunities.filter((o) => o.ownerId === u.id && o.stage.terminalType === 'LOST' && inside(o.lostAt, start, cutoff))
          .map((o) => ({ id: o.id, label: o.title, href: `/opportunities/${o.id}` })),
        winRate: opportunities.filter((o) => o.ownerId === u.id &&
          ((o.stage.terminalType === 'WON' && inside(o.wonAt, start, cutoff)) ||
           (o.stage.terminalType === 'LOST' && inside(o.lostAt, start, cutoff))))
          .map((o) => ({ id: o.id, label: `${o.title} · ${o.stage.terminalType === 'WON' ? 'موفق' : 'ازدست‌رفته'}`, href: `/opportunities/${o.id}` })),
        onTimeRate: tasks.filter((t) => t.assignedToId === u.id && t.dueAt && inside(t.completedAt, start, cutoff))
          .map((t) => ({ id: t.id, label: t.completedAt! <= t.dueAt! ? 'انجام به‌موقع' : 'انجام با تأخیر', href: `/tasks/${t.id}` })),
      } };
    });
    const leaderboardKeys = [...activityTypes.map((a) => `activity:${a.code}`), 'wonCount', 'customerCount', 'newCustomers', ...(financialVisible ? ['wonValue'] : [])];
    const leaders = leaderboardKeys.map((key) => {
      const best = Math.max(0, ...members.map((m) => m.values[key] ?? 0));
      return { key, label: metrics.find((m) => m.key === key)!.label, value: best,
        userIds: best > 0 ? members.filter((m) => m.values[key] === best).map((m) => m.user.id) : [] };
    });
    return {
      period: { year, month, timezone, start: start.toISOString(), end: end.toISOString(), cutoff: cutoff.toISOString(), partial,
        previousStart: previousStart.toISOString(), previousEnd: previousEnd.toISOString() },
      financialVisible, metrics, members, leaders, summary: build(ids),
      trend: [...historicalRanges.slice(-11).map((r) => ({ year: r.year, month: r.month, values: calculate(ids, r.start, r.end) })),
        { year, month, values: calculate(ids, start, cutoff) }],
      definitions: { sales: 'estimatedValue', attribution: 'opportunity.ownerId', customers: 'distinct companyId',
        newCustomers: 'first successful sale across the organization', historicalTeams: 'current membership',
        history: 'complete months since first recorded activity; zero months included' },
    };
  }
}
