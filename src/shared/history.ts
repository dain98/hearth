import type { Share } from "./money.ts";
import type { Expense } from "./types.ts";

// Housemates can change their names, so keep the names everyone saw at the time.
export type RecordedExpense = Omit<Expense, "shares"> & {
  payerName: string; shares: (Share & { name: string })[]; receiptId: number | null;
};
export type HistoryEvent = {
  id: number; actor: number | null; actorName: string | null; at: string; currency: string;
  before: RecordedExpense | null; after: RecordedExpense | null; undoOf: number | null; canUndo: boolean;
};
export type HistoryPage = { events: HistoryEvent[]; more: boolean };
