// All amounts are integers in the currency's smallest unit.
export type Share = { memberId: number; amount: number };
export type Transfer = { from: number; to: number; amount: number };

/** Splits evenly. Odd pennies go one each, starting with whoever paid. */
export function splitEqually(amount: number, memberIds: number[], payerId: number): Share[] {
  const ids = [...new Set(memberIds)].sort((a, b) => Number(b === payerId) - Number(a === payerId) || a - b);
  const base = Math.floor(amount / ids.length);
  const odd = amount - base * ids.length;
  return ids.map((memberId, i) => ({ memberId, amount: base + (i < odd ? 1 : 0) }));
}

/** Divides a total in proportion to the weights. Odd pennies go to whoever lost the most to rounding. */
export function apportion(total: number, weights: Share[]): Share[] {
  const whole = weights.reduce((t, w) => t + w.amount, 0);
  const parts = weights.map(({ memberId, amount }) => {
    const lost = (total * amount) % whole;
    return { memberId, amount: (total * amount - lost) / whole, lost };
  });
  const odd = total - parts.reduce((t, p) => t + p.amount, 0);
  return parts.sort((a, b) => b.lost - a.lost).map(({ memberId, amount }, i) => ({ memberId, amount: amount + (i < odd ? 1 : 0) }));
}

/** 100%, in the hundredths of a percent that percentages are counted in. */
export const ALL = 10_000;
/** Sets one person's percentage. The others keep their proportions and make up the rest, except anyone locked. */
export function rebalance(from: Share[], memberId: number, percent: number, locked: number[]): Share[] {
  const others = from.filter((s) => s.memberId !== memberId && !locked.includes(s.memberId));
  if (!others.length) return from;
  const room = ALL - from.reduce((t, s) => t + (s.memberId !== memberId && locked.includes(s.memberId) ? s.amount : 0), 0);
  const amount = Math.min(percent, room);
  const weights = others.some((s) => s.amount) ? others : others.map((s) => ({ ...s, amount: 1 }));
  const next = new Map(apportion(room - amount, weights).map((s) => [s.memberId, s.amount])).set(memberId, amount);
  return from.map((s) => ({ ...s, amount: next.get(s.memberId) ?? s.amount }));
}
export type Split = { equally: number[] } | { exactly: Share[] } | { percentages: Share[] };
export const shareOut = (split: Split, amount: number, payerId: number) =>
  "equally" in split ? splitEqually(amount, split.equally, payerId) : "exactly" in split ? split.exactly : apportion(amount, split.percentages);

/** Turns balances (positive: is owed) into at most n-1 payments. */
export function settle(balances: Map<number, number>): Transfer[] {
  const owed = [...balances].filter(([, b]) => b > 0);
  const owing = [...balances].filter(([, b]) => b < 0).map(([id, b]): [number, number] => [id, -b]);
  const transfers: Transfer[] = [];
  const largestFirst = (a: [number, number], b: [number, number]) => b[1] - a[1] || a[0] - b[0];
  while (owed.length && owing.length) {
    owed.sort(largestFirst);
    owing.sort(largestFirst);
    const to = owed[0]!, from = owing[0]!;
    const amount = Math.min(to[1], from[1]);
    transfers.push({ from: from[0], to: to[0], amount });
    if (!(to[1] -= amount)) owed.shift();
    if (!(from[1] -= amount)) owing.shift();
  }
  return transfers;
}

// From ISO 4217. Browsers' own tables differ between versions, which would make the
// same stored amount look 100 times bigger on one phone than on another.
const DIGITS = new Map<string, number>([
  ..."BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF".split(" ").map((c) => [c, 0] as const),
  ..."BHD IQD JOD KWD LYD OMR TND".split(" ").map((c) => [c, 3] as const),
  ["CLF", 4], ["UYW", 4],
]);
export const currencyDigits = (currency: string) => DIGITS.get(currency) ?? 2;
