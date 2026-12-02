import { zonedMidnightUtc } from '../common/dates/timezone-boundary.util';

export function persianParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', {
    timeZone, year: 'numeric', month: 'numeric', day: 'numeric',
  }).formatToParts(date);
  const value = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: value('year'), month: value('month'), day: value('day') };
}

export function shiftMonth(year: number, month: number, offset: number) {
  const absolute = year * 12 + month - 1 + offset;
  return { year: Math.floor(absolute / 12), month: ((absolute % 12) + 12) % 12 + 1 };
}

// Locate the Gregorian calendar day with Intl's Persian calendar (including leap years).
export function persianMonthStart(year: number, month: number, timeZone: string) {
  let low = Math.floor(Date.UTC(year + 621, 0, 1) / 86400000);
  let high = Math.floor(Date.UTC(year + 622, 11, 31) / 86400000);
  const key = year * 10000 + month * 100 + 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const p = persianParts(new Date(mid * 86400000), 'UTC');
    if (p.year * 10000 + p.month * 100 + p.day < key) low = mid + 1;
    else high = mid;
  }
  const day = new Date(low * 86400000);
  return zonedMidnightUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), timeZone);
}
