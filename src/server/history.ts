import type { HistoryEvent, HistoryPage, RecordedExpense } from "../shared/history.ts";
import { currencyDigits } from "../shared/money.ts";
import type { Db } from "./db.ts";
import { notify } from "./notifications.ts";

// A change keeps the photo's id. Only the link to the current photo goes away on deletion.
export const historyMigration = `
  CREATE TABLE history_receipts (id INTEGER PRIMARY KEY, jpeg BLOB NOT NULL) STRICT;
  INSERT INTO history_receipts SELECT expense_id, jpeg FROM receipts;
  DROP TABLE receipts;
  CREATE TABLE receipts (
    expense_id INTEGER PRIMARY KEY REFERENCES expenses ON DELETE CASCADE,
    receipt_id INTEGER NOT NULL REFERENCES history_receipts
  ) STRICT;
  INSERT INTO receipts SELECT id, id FROM history_receipts;

  CREATE TABLE expense_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT, expense_id INTEGER NOT NULL,
    actor INTEGER REFERENCES members, actor_name TEXT, at TEXT NOT NULL, currency TEXT NOT NULL,
    before_json TEXT, after_json TEXT, undo_of INTEGER UNIQUE REFERENCES expense_history,
    CHECK (before_json IS NOT NULL OR after_json IS NOT NULL)
  ) STRICT;
  CREATE INDEX history_by_expense ON expense_history(expense_id, id);
`;

function linkReceipt(db: Db, expenseId: number, receiptId: number | null) {
  if (receiptId === null) db.run("DELETE FROM receipts WHERE expense_id = ?", expenseId);
  else db.run("INSERT OR REPLACE INTO receipts VALUES (?, ?)", expenseId, receiptId);
}

export function saveReceipt(db: Db, expenseId: number, photo: string | null | undefined) {
  if (photo === undefined) return;
  const id = photo === null ? null : db.run("INSERT INTO history_receipts (jpeg) VALUES (?)", Buffer.from(photo, "base64")).id;
  linkReceipt(db, expenseId, id);
}

export function capture(db: Db, id: number): RecordedExpense {
  const e = db.get<Omit<RecordedExpense, "shares" | "isPayment" | "hasReceipt"> & { isPayment: number }>(`
    SELECT e.id, e.revision, e.description, e.note, e.amount, e.payer_id AS payerId, m.name AS payerName,
           e.date, e.is_payment AS isPayment, r.receipt_id AS receiptId
    FROM expenses e JOIN members m ON m.id = e.payer_id LEFT JOIN receipts r ON r.expense_id = e.id
    WHERE e.id = ?`, id)!;
  const shares = db.all<RecordedExpense["shares"][number]>(`
    SELECT s.member_id AS memberId, m.name, s.amount FROM shares s JOIN members m ON m.id = s.member_id
    WHERE s.expense_id = ? ORDER BY s.member_id`, id);
  return { ...e, isPayment: !!e.isPayment, hasReceipt: e.receiptId !== null, shares };
}

export function record(db: Db, actor: number | null, now: Date, before: RecordedExpense | null, after: RecordedExpense | null, undoOf: number | null = null) {
  db.run(`INSERT INTO expense_history (expense_id, actor, actor_name, at, currency, before_json, after_json, undo_of)
    SELECT ?, ?, (SELECT name FROM members WHERE id = ?), ?, currency, ?, ?, ? FROM house`,
    (after ?? before)!.id, actor, actor, now.toISOString(), before && JSON.stringify(before), after && JSON.stringify(after), undoOf);
  // An edit can remove a participant just as easily as it can add one.
  const involved = new Set<number>();
  for (const entry of [before, after]) {
    if (!entry) continue;
    involved.add(entry.payerId);
    for (const share of entry.shares) involved.add(share.memberId);
  }
  if (actor === null) notify(db, actor, now, "bills", "A monthly bill you share was posted.", involved);
  else if (before || undoOf !== null) {
    const item = (after ?? before)!.isPayment ? "A payment" : "An expense";
    const action = !after ? "deleted" : !before ? "restored" : "edited";
    notify(db, actor, now, "changes", `${item} involving you was ${action}.`, involved);
  } else if (after!.isPayment) notify(db, actor, now, "payments", "A payment involving you was recorded.", involved);
  else notify(db, actor, now, "expenses", "A housemate added an expense you share.", involved);
}

type Row = Omit<HistoryEvent, "before" | "after" | "canUndo"> & {
  before: string | null; after: string | null; latest: number; revision: number | null; currentCurrency: string;
};
const eventQuery = `
  SELECT h.id, h.actor, h.actor_name AS actorName, h.at, h.currency, h.undo_of AS undoOf,
         h.before_json AS before, h.after_json AS after, e.revision, (SELECT currency FROM house) AS currentCurrency,
         NOT EXISTS (SELECT 1 FROM expense_history newer WHERE newer.expense_id = h.expense_id AND newer.id > h.id) AS latest
  FROM expense_history h LEFT JOIN expenses e ON e.id = h.expense_id`;

const contribution = (e: RecordedExpense | null, id: number) =>
  (e?.payerId === id ? e.amount : 0) - (e?.shares.find((s) => s.memberId === id)?.amount ?? 0);

// A creation or restore adds one live payment and a deletion removes one; edits leave the count
// alone. Two installments that once coexisted can be restored in either order.
function paidTogether(db: Db, a: number, b: number) {
  return !!db.get(`
    SELECT 1 FROM (
      SELECT SUM(CASE WHEN before_json IS NULL THEN 1 WHEN after_json IS NULL THEN -1 ELSE 0 END)
        OVER (ORDER BY id) AS live
      FROM expense_history WHERE expense_id IN (?, ?)
    ) WHERE live = 2`, a, b);
}

/** Compare only live payments entered (or restored) since the screen opened or the payment was deleted.
 * Without both item lists, conservatively match the total. */
export function paymentConflict(db: Db, from: number, to: number, amount: number,
  source: { after: number; items?: { id: number }[] } | { deletion: number; payment: number }) {
  const restoring = "deletion" in source;
  const selected = restoring
    ? "SELECT expense_id FROM payment_items WHERE payment_id = ?"
    : "SELECT value AS expense_id FROM json_each(?)";
  const newer = restoring
    ? "EXISTS (SELECT 1 FROM expense_history h WHERE h.expense_id = e.id AND h.id > ? AND h.after_json IS NOT NULL AND h.before_json IS NULL)"
    : "e.entry > ?";
  const candidates = db.iterate<{ id: number; overlap: number }>(`
    WITH selected AS (${selected})
    SELECT e.id, EXISTS (SELECT 1 FROM payment_items i JOIN selected USING (expense_id) WHERE i.payment_id = e.id) AS overlap
    FROM expenses e JOIN shares s ON s.expense_id = e.id
    WHERE e.is_payment AND e.payer_id = ? AND s.member_id = ? AND ${newer}
      AND (overlap OR (e.amount = ? AND (NOT EXISTS (SELECT 1 FROM selected)
        OR NOT EXISTS (SELECT 1 FROM payment_items WHERE payment_id = e.id))))`,
    restoring ? source.payment : JSON.stringify(source.items?.map((i) => i.id) ?? []),
    from, to, restoring ? source.deletion : source.after, amount);
  for (const payment of candidates) {
    if (restoring && payment.overlap && paidTogether(db, source.payment, payment.id)) continue;
    return true;
  }
  return false;
}

function readEvents(db: Db, rows: Row[]): HistoryEvent[] {
  const departed = db.all<{ id: number; amount: number }>(`
    SELECT m.id, COALESCE(b.amount, 0) AS amount FROM members m
    LEFT JOIN balances b ON b.member_id = m.id WHERE NOT m.active`);
  return rows.map(({ before, after, latest, revision, currentCurrency, ...event }) => {
    const old: RecordedExpense | null = before && JSON.parse(before);
    const saved: RecordedExpense | null = after && JSON.parse(after);
    const current = !!latest && revision === (saved?.revision ?? null);
    const live = current && !!saved;
    const canUndo = !!old && !event.undoOf && current
      && currencyDigits(event.currency) === currencyDigits(currentCurrency)
      && !(old.isPayment && !saved && paymentConflict(db, old.payerId, old.shares[0]!.memberId, old.amount,
        { deletion: event.id, payment: old.id }))
      && departed.every(({ id, amount }) => {
        // Someone who left can move towards zero but not past it, in either direction.
        const next = amount + contribution(old, id) - contribution(saved, id);
        return next >= Math.min(amount, 0) && next <= Math.max(amount, 0);
      });
    return { ...event, before: old, after: saved, live, canUndo };
  });
}

const PAGE = 50;
export function history(db: Db, beforeId = Number.MAX_SAFE_INTEGER): HistoryPage {
  const rows = db.all<Row>(`${eventQuery} WHERE h.id < ? ORDER BY h.id DESC LIMIT ?`, beforeId, PAGE + 1);
  const more = rows.length > PAGE;
  if (more) rows.pop();
  return { events: readEvents(db, rows), more };
}

/** Recheck eligibility and append the reversal in the same transaction as the restore. */
export function undo(db: Db, eventId: number, actor: number, now: Date): boolean {
  const [event] = readEvents(db, db.all<Row>(`${eventQuery} WHERE h.id = ?`, eventId));
  if (!event?.canUndo) return false;
  const e = event.before!;
  if (event.after) {
    db.run("UPDATE expenses SET description = ?, note = ?, amount = ?, payer_id = ?, date = ? WHERE id = ?",
      e.description, e.note, e.amount, e.payerId, e.date, e.id);
    db.run("DELETE FROM shares WHERE expense_id = ?", e.id);
  } else {
    // A restored payment must be visible to duplicate checks on screens opened while it was missing.
    db.run("UPDATE house SET ledger = ledger + 1");
    db.run(`INSERT INTO expenses (id, description, note, amount, payer_id, date, is_payment, entry)
      SELECT ?, ?, ?, ?, ?, ?, ?, ledger FROM house`, e.id, e.description, e.note, e.amount, e.payerId, e.date, Number(e.isPayment));
  }
  for (const s of e.shares) db.run("INSERT INTO shares VALUES (?, ?, ?)", e.id, s.memberId, s.amount);
  if (e.receiptId !== (event.after?.receiptId ?? null)) linkReceipt(db, e.id, e.receiptId);
  record(db, actor, now, event.after, capture(db, e.id), eventId);
  return true;
}
