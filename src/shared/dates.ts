// Dates are yyyy-mm-dd strings in the house's timezone. Weeks are counted from
// Monday 1969-12-29, so consecutive weeks are consecutive integers.
const DAY = 86_400_000;
const toDay = (date: string) => Date.parse(date) / DAY;
const fromDay = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export const addDays = (date: string, days: number) => fromDay(toDay(date) + days);
export const daysBetween = (from: string, to: string) => toDay(to) - toDay(from);
export const weekOf = (date: string) => Math.floor((toDay(date) + 3) / 7);
export const weekdayOf = (date: string) => (toDay(date) + 3) % 7;
export const dateInWeek = (week: number, weekday: number) => fromDay(week * 7 - 3 + weekday);

/** The given day of the month after `date`'s month, clamped to that month's length. */
export function nextMonthly(date: string, day: number) {
  const [y, m] = date.split("-").map(Number) as [number, number];
  return monthDay(y, m + 1, day);
}

export function previousMonthly(date: string, day: number) {
  const [y, m] = date.split("-").map(Number) as [number, number];
  return monthDay(y, m - 1, day);
}

/** The first date on or after `from` that falls on `day` of a month. */
export function firstMonthly(from: string, day: number) {
  const [y, m] = from.split("-").map(Number) as [number, number];
  const candidate = monthDay(y, m, day);
  return candidate >= from ? candidate : monthDay(y, m + 1, day);
}

/** A day of a month, or its last day if the month is shorter. */
export function monthDay(year: number, month: number, day: number) {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1, Math.min(day, last))).toISOString().slice(0, 10);
}

export function localNow(timezone: string, now: Date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}
