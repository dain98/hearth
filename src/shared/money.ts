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

export const currencyDigits = (currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
