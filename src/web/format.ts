import { daysBetween } from "../shared/dates.ts";
import { currencyDigits } from "../shared/money.ts";
import type { House, Member } from "../shared/types.ts";

const asDate = (date: string) => new Date(`${date}T00:00:00Z`);
const format = (options: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", ...options });
  return (date: string) => f.format(asDate(date));
};
export const dayMonth = format({ day: "numeric", month: "short" });
export const weekday = format({ weekday: "long" });
export const weekdayDate = format({ weekday: "short", day: "numeric", month: "short" });
export const month = format({ month: "long" });
export const monthYear = format({ month: "long", year: "numeric" });

export const money = (amount: number, currency: string) =>
  new Intl.NumberFormat(undefined, { style: "currency", currency, minimumFractionDigits: currencyDigits(currency), maximumFractionDigits: currencyDigits(currency) }).format(amount / 10 ** currencyDigits(currency));

/** Reads "18.40" or "18,40" as 1840. NaN if it isn't a plain amount. */
export const parseMoney = (text: string, currency: string) => parseDecimal(text, currencyDigits(currency));
/** Reads "12.5" as a whole number of the smallest unit, given how many decimals it has. */
export function parseDecimal(text: string, d: number) {
  const m = /^(\d+)(?:[.,](\d+))?$/.exec(text.trim());
  if (!m || (m[2]?.length ?? 0) > d) return NaN;
  return Number(m[1]! + (m[2] ?? "").padEnd(d, "0"));
}
export const moneyInput = (amount: number, currency: string) => (amount / 10 ** currencyDigits(currency)).toFixed(currencyDigits(currency));

export const memberOf = (house: House, id: number) => house.members.find((m) => m.id === id)!;
export const nameOf = (house: House, id: number) => (id === house.me.id ? "You" : memberOf(house, id).name);
export const active = (house: House): Member[] => house.members.filter((m) => m.active);
export const list = (items: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(items);

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
/** "tomorrow", "in 9 days", "in 3 weeks", "in 4 months". */
export function howSoon(today: string, date: string) {
  const days = daysBetween(today, date);
  if (days < 14) return relative.format(days, "day");
  return days < 60 ? relative.format(Math.round(days / 7), "week") : relative.format(Math.round(days / 30.4), "month");
}
