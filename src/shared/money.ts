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

export type Split = { equally: number[] } | { exactly: Share[] };
export const shareOut = (split: Split, amount: number, payerId: number) =>
  "equally" in split ? splitEqually(amount, split.equally, payerId) : split.exactly;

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
