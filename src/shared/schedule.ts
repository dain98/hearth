import { addDays, dateInWeek, monthDay, weekdayOf, weekOf, WEEKDAYS } from "./dates.ts";

export const LAST_DAY = 31;
/** Weekdays count from Monday as 0. A `day` of 31 means the last day of the month; `nth` -1 means the last one. */
export type Schedule =
  | { kind: "week"; every: number; days: number[] }
  | { kind: "day"; every: number; day: number }
  | { kind: "nth"; every: number; nth: number; weekday: number };
/** Whether the next person takes over at every occurrence or once per period (week or month). */
export type TurnBy = "time" | "period";
export type Slot = { date: string; index: number };

const periodOf = (s: Schedule, date: string) =>
  s.kind === "week" ? weekOf(date) : Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;

function datesIn(s: Schedule, period: number): string[] {
  if (s.kind === "week") return s.days.map((d) => dateInWeek(period, d));
  const year = Math.floor(period / 12), month = (period % 12) + 1;
  if (s.kind === "day") return [monthDay(year, month, s.day)];
  if (s.nth === -1) {
    const last = monthDay(year, month, LAST_DAY);
    return [addDays(last, -((weekdayOf(last) - s.weekday + 7) % 7))];
  }
  const first = monthDay(year, month, 1);
  return [addDays(first, ((s.weekday - weekdayOf(first) + 7) % 7) + (s.nth - 1) * 7)];
}

/** Due dates on or after both `start` and `from`, without end. `index` says whose turn it is. */
export function* slots(s: Schedule, turnBy: TurnBy, start: string, from: string): Generator<Slot, never> {
  const base = periodOf(s, start);
  const skipped = turnBy === "time" ? datesIn(s, base).filter((d) => d < start).length : 0;
  for (let k = Math.max(0, Math.floor((periodOf(s, from) - base) / s.every)); ; k++) {
    const dates = datesIn(s, base + k * s.every);
    for (const [i, date] of dates.entries()) {
      if (date >= start && date >= from) yield { date, index: turnBy === "time" ? k * dates.length + i - skipped : k };
    }
  }
}

export function lastSlotBefore(s: Schedule, turnBy: TurnBy, start: string, before: string): Slot | null {
  const base = periodOf(s, start);
  let last: Slot | null = null;
  const from = base + Math.max(0, Math.floor((periodOf(s, before) - base) / s.every) - 1) * s.every;
  const first = datesIn(s, from)[0]!;
  for (const slot of slots(s, turnBy, start, first < start ? start : first)) {
    if (slot.date >= before) return last;
    last = slot;
  }
  return last;
}

/** Where a schedule starts counting. If nothing is left in this week or month, that's the next one. */
export function startFrom(s: Schedule, wanted: string) {
  const period = periodOf(s, wanted);
  if (datesIn(s, period).some((d) => d >= wanted)) return wanted;
  return s.kind === "week" ? dateInWeek(period + 1, 0) : monthDay(Math.floor((period + 1) / 12), ((period + 1) % 12) + 1, 1);
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
export const NTH = [[1, "first"], [2, "second"], [3, "third"], [4, "fourth"], [-1, "last"]] as const;
export const dayName = (day: number) => (day === LAST_DAY ? "last day" : ordinal(day));

export function describe(s: Schedule): string {
  if (s.kind === "week") {
    const names = new Intl.ListFormat("en").format(s.days.map((d) => WEEKDAYS[d]!));
    if (s.every > 2) return `Every ${s.every} weeks on ${names}`;
    if (s.every === 2) return s.days.length === 1 ? `Every other ${names}` : `Every other week on ${names}`;
    if (s.days.length === 7) return "Every day";
    return s.days.join() === "0,1,2,3,4" ? "Monday to Friday" : `Every ${names}`;
  }
  const on = s.kind === "day" ? dayName(s.day) : `${NTH.find(([n]) => n === s.nth)![1]} ${WEEKDAYS[s.weekday]}`;
  if (s.every > 1) return `Every ${s.every} months on the ${on}`;
  return `${on[0]!.toUpperCase()}${on.slice(1)} of each month`;
}
