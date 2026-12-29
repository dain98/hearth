import { currencyDigits } from "./money.ts";

export type ReceiptFacts = { shop: string | null; amount: number | null; date: string | null };

function amountsIn(line: string, digits: number): number[] {
  // Scans often put a space beside the decimal point.
  const tidy = line.replace(/(\d)\s*([.,])\s*(?=\d)/g, "$1$2");
  const pattern = digits === 0 ? /(?<![\d.,:/-])(?:\d{1,3}(?:[.,]\d{3})+|\d{3,8})(?![\d:/-])/g : /(?<![\d.,])(?:\d{1,3}(?:[.,]\d{3})+|\d{1,7})[.,]\d{2}(?![\d%.,])/g;
  return [...tidy.matchAll(pattern)].map((m) => Number(m[0].replace(/[.,]/g, "")));
}

const BEST_TOTAL = /grand\s*total|(?:amount|balance|total)\s*(?:due|paid)|to\s*pay|합\s*계|총\s*액|결\s*제\s*금\s*액|받\s*을\s*금\s*액/i;
const TOTAL = /\bt[o0]ta[l1i]\b/i;
const NOT_TOTAL = /sub\s*-?\s*t[o0]ta|saving|discount|^\W*(?:sales\s*)?(?:tax|vat)|t[o0]ta[l1i]\s*(?:tax|vat|items?|savings?|discount)|\bchange\b|\btender|\bcash\b|points|소\s*계|부\s*가\s*세|할\s*인|거\s*스\s*름/i;

function findTotal(lines: string[], digits: number) {
  const usable = lines.map((line) => (NOT_TOTAL.test(line) ? [] : amountsIn(line, digits)));
  for (const pattern of [BEST_TOTAL, TOTAL]) {
    const totals = lines.flatMap((line, i) => {
      if (!pattern.test(line) || NOT_TOTAL.test(line)) return [];
      // The amount can land on the line below when columns are far apart.
      return (usable[i]!.length ? usable[i]! : usable[i + 1] ?? []).slice(-1);
    });
    if (totals.length) return Math.max(...totals);
  }
  // Without decimals a long number could be anything, so don't guess.
  const all = digits ? usable.flat() : [];
  return all.length ? Math.max(...all) : null;
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

/** A real yyyy-mm-dd date from the last two years. */
export function plausibleDate(date: string, today: string) {
  const time = Date.parse(date);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === date && date <= today && date >= `${Number(today.slice(0, 4)) - 2}${today.slice(4)}`;
}

function findDate(text: string, monthFirst: boolean, today: string) {
  const candidates: [string, string, string][] = [];
  for (const m of text.matchAll(/\b(20\d\d)\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})(?!\d)/g)) candidates.push([m[1]!, m[2]!, m[3]!]);
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})[-./](\d{1,2})[-./](20\d\d|\d\d)(?!\d)/g)) {
    const [a, b] = [m[1]!, m[2]!];
    const swap = Number(b) > 12 || (monthFirst && Number(a) <= 12);
    candidates.push([m[3]!, swap ? a : b, swap ? b : a]);
  }
  const month = (name: string) => String(MONTHS.indexOf(name.toLowerCase()) + 1);
  const names = `(${MONTHS.join("|")})[a-z]*`;
  for (const m of text.matchAll(new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[\\s.-]*${names}[\\s.,-]*(20\\d\\d|\\d\\d)(?!\\d)`, "gi"))) candidates.push([m[3]!, month(m[2]!), m[1]!]);
  for (const m of text.matchAll(new RegExp(`\\b${names}[\\s.]*(\\d{1,2})(?:st|nd|rd|th)?[\\s,]+(20\\d\\d|\\d\\d)(?!\\d)`, "gi"))) candidates.push([m[3]!, month(m[1]!), m[2]!]);
  for (const [y, m, d] of candidates) {
    const date = `${y.length === 2 ? "20" : ""}${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
    if (plausibleDate(date, today)) return date;
  }
  return null;
}

/** Picks the useful parts out of a receipt's recognised text. Anything uncertain is null. */
export function readReceiptText(text: string, currency: string, today: string): ReceiptFacts {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const shop = lines.slice(0, 6).find((l) => (l.match(/\p{L}/gu)?.length ?? 0) >= 3 && (l.match(/\p{L}/gu)!.length > l.replace(/\s/g, "").length * 0.6)
    && !/receipt|invoice|welcome|thank|영\s*수\s*증/i.test(l));
  return {
    shop: shop?.replace(/^[^\p{L}\d]+|[^\p{L}\d.)]+$/gu, "").slice(0, 60) ?? null,
    amount: findTotal(lines, currencyDigits(currency)) || null,
    date: findDate(text, currency === "USD", today),
  };
}
