import { addDays, dateInWeek, daysBetween, localNow, nextMonthly, previousMonthly, weekOf } from "../shared/dates.ts";
import { ALL, apportion, settle, shareOut, type Share, type Split } from "../shared/money.ts";
import { lastSlotBefore, slots, startFrom, type Schedule, type Slot, type TurnBy } from "../shared/schedule.ts";
import type { Bill, Chore, Expense, House, Member, Note, Supply, Turn } from "../shared/types.ts";
import type { Db } from "./db.ts";

type HouseRow = { name: string; currency: string; timezone: string; reminder_hour: number; vision_url: string | null; vision_model: string | null; vision_key: string | null; ledger: number };
type ChoreRow = { id: number; name: string; schedule: string; turn_by: TurnBy; starts_on: string };

export const houseRow = (db: Db) => db.get<HouseRow>("SELECT * FROM house");
export const today = (db: Db, now: Date) => localNow(houseRow(db)!.timezone, now).date;
export const activeIds = (db: Db) => db.all<{ id: number }>("SELECT id FROM members WHERE active ORDER BY id").map((m) => m.id);

/** The turn a chore is on: a late one if there is one, otherwise the first from today. */
const running = (c: Chore, date: string) => c.weeks.flat().find((t) => t.late || t.due >= date) ?? c.next;

export function getChores(db: Db, date: string): Chore[] {
  const handovers = new Map(db.all<{ chore_id: number; due: string; member_id: number }>("SELECT * FROM handovers").map((h) => [`${h.chore_id}:${h.due}`, h.member_id]));
  const done = new Set(db.all<{ chore_id: number; due: string }>("SELECT * FROM completions").map((c) => `${c.chore_id}:${c.due}`));
  const monday = dateInWeek(weekOf(date), 0);
  return db.all<ChoreRow>("SELECT * FROM chores ORDER BY id").map((c) => {
    const schedule = JSON.parse(c.schedule) as Schedule;
    const stored = db.all<{ member_id: number }>("SELECT member_id FROM rotation WHERE chore_id = ? ORDER BY position", c.id).map((r) => r.member_id);
    const toTurn = (slot: Slot, following: string): Turn => {
      const key = `${c.id}:${slot.date}`;
      const isDone = done.has(key);
      const overdue = !isDone && slot.date < date;
      return {
        due: slot.date, memberId: handovers.get(key) ?? stored[slot.index % stored.length]!, done: isDone,
        late: overdue && following > date, missed: overdue && following <= date, open: isDone || slot.date < addDays(monday, 7),
      };
    };
    const weeks: Turn[][] = [[], [], [], []];
    const later: Turn[] = [];
    const unseen = new Set(stored);
    const indexes = new Map<string, number>();
    let next: Turn | null = null;
    let previous = lastSlotBefore(schedule, c.turn_by, c.starts_on, monday);
    for (const slot of slots(schedule, c.turn_by, c.starts_on, monday > c.starts_on ? monday : c.starts_on)) {
      if (previous) {
        const turn = toTurn(previous, slot.date);
        indexes.set(turn.due, previous.index);
        const column = Math.floor(daysBetween(monday, turn.due) / 7);
        if (!next && !turn.done && turn.due >= date) next = { ...turn, open: true };
        if (column < 0 ? turn.late : column < 4) weeks[Math.max(0, column)]!.push(next?.due === turn.due ? next : turn);
        if (column >= 4) {
          later.push(next?.due === turn.due ? next : turn);
          if (!turn.done) unseen.delete(turn.memberId);
          if (next && !unseen.size) break;
        }
      }
      previous = slot;
    }
    const chore: Chore = { id: c.id, name: c.name, schedule, turnBy: c.turn_by, rotation: stored, weeks, later, next: next! };
    const start = indexes.get(running(chore, date).due)! % stored.length;
    chore.rotation = [...stored.slice(start), ...stored.slice(0, start)];
    return chore;
  }).sort((a, b) => running(a, date).due.localeCompare(running(b, date).due) || a.id - b.id);
}

export type ChoreInput = { name: string; schedule: Schedule; turnBy: TurnBy; rotation: number[]; startOn?: string };

function writeRotation(db: Db, choreId: number, rotation: number[]) {
  db.run("DELETE FROM rotation WHERE chore_id = ?", choreId);
  rotation.forEach((m, i) => db.run("INSERT INTO rotation VALUES (?, ?, ?)", choreId, i, m));
}

export function addChore(db: Db, input: ChoreInput, date: string) {
  const { id } = db.run("INSERT INTO chores (name, schedule, turn_by, starts_on) VALUES (?, ?, ?, ?)",
    input.name, JSON.stringify(input.schedule), input.turnBy, startFrom(input.schedule, input.startOn ?? date));
  writeRotation(db, id, input.rotation);
}

/**
 * A new order restarts the rotation at the turn now running, with the first
 * person taking it. A new schedule restarts from `startOn`, or today.
 */
export function updateChore(db: Db, id: number, input: ChoreInput, date: string) {
  const old = getChores(db, date).find((c) => c.id === id);
  if (!old) return false;
  db.run("UPDATE chores SET name = ? WHERE id = ?", input.name, id);
  const rescheduled = input.startOn !== undefined || JSON.stringify(input.schedule) !== JSON.stringify(old.schedule);
  if (!rescheduled && input.turnBy === old.turnBy && input.rotation.join() === old.rotation.join()) return true;
  const startsOn = rescheduled ? startFrom(input.schedule, input.startOn ?? date) : running(old, date).due;
  db.run("UPDATE chores SET schedule = ?, turn_by = ?, starts_on = ? WHERE id = ?", JSON.stringify(input.schedule), input.turnBy, startsOn, id);
  writeRotation(db, id, input.rotation);
  return true;
}

/** Adds a new housemate to the end of every rotation that everyone else shares. */
export function joinRotations(db: Db, memberId: number, date: string) {
  const others = activeIds(db).filter((id) => id !== memberId);
  for (const c of getChores(db, date)) {
    if (others.every((id) => c.rotation.includes(id))) updateChore(db, c.id, { ...c, rotation: [...c.rotation, memberId] }, date);
  }
}

/** Takes a departing housemate out of upcoming turns and bills. Call once they are inactive, and no bill needs them. */
export function leaveHouse(db: Db, memberId: number, date: string) {
  for (const c of getChores(db, date)) {
    db.run("DELETE FROM handovers WHERE chore_id = ? AND member_id = ? AND due >= ?", c.id, memberId, running(c, date).due);
    if (!c.rotation.includes(memberId)) continue;
    const rest = c.rotation.filter((id) => id !== memberId);
    updateChore(db, c.id, { ...c, rotation: rest.length ? rest : activeIds(db) }, date);
  }
  for (const { id, split } of getBills(db)) {
    if (!("percentages" in split) || !split.percentages.some((s) => s.memberId === memberId)) continue;
    setBillSplit(db, id, { percentages: apportion(ALL, split.percentages.filter((s) => s.memberId !== memberId)) });
  }
  db.run("DELETE FROM bill_members WHERE member_id = ?", memberId);
}

export function balances(db: Db) {
  return new Map(
    db.all<{ id: number; amount: number }>(`
      SELECT m.id, COALESCE((SELECT SUM(amount) FROM expenses WHERE payer_id = m.id), 0)
                 - COALESCE((SELECT SUM(amount) FROM shares WHERE member_id = m.id), 0) AS amount
      FROM members m`).map((r) => [r.id, r.amount]),
  );
}

export type ExpenseInput = { description: string; note?: string; amount: number; payerId: number; date: string; isPayment?: boolean; shares: Share[] };

export function saveExpense(db: Db, e: ExpenseInput, id?: number) {
  if (id === undefined) {
    db.run("UPDATE house SET ledger = ledger + 1");
    id = db.run("INSERT INTO expenses (description, note, amount, payer_id, date, is_payment, entry) VALUES (?, ?, ?, ?, ?, ?, (SELECT ledger FROM house))",
      e.description, e.note ?? "", e.amount, e.payerId, e.date, e.isPayment ? 1 : 0).id;
  } else {
    db.run("UPDATE expenses SET description = ?, note = COALESCE(?, note), amount = ?, payer_id = ?, date = ? WHERE id = ?",
      e.description, e.note ?? null, e.amount, e.payerId, e.date, id);
    db.run("DELETE FROM shares WHERE expense_id = ?", id);
  }
  for (const s of e.shares) if (s.amount) db.run("INSERT INTO shares VALUES (?, ?, ?)", id, s.memberId, s.amount);
  return id;
}

const getBills = (db: Db): Bill[] =>
  db.all<Omit<Bill, "split" | "missedOn"> & { lastOn: string | null }>("SELECT id, description, note, amount, payer_id AS payerId, day, next_on AS nextOn, last_on AS lastOn FROM bills ORDER BY next_on, id").map(({ lastOn, ...b }) => {
    const before = previousMonthly(b.nextOn, b.day);
    // Compared by month, because the day can be changed in between.
    const missedOn = lastOn && lastOn.slice(0, 7) >= before.slice(0, 7) ? null : before;
    const rows = db.all<{ memberId: number; amount: number | null; percent: number | null }>("SELECT member_id AS memberId, amount, percent FROM bill_members WHERE bill_id = ? ORDER BY member_id", b.id);
    const exactly = rows.flatMap(({ memberId, amount }) => amount === null ? [] : [{ memberId, amount }]);
    const percentages = rows.flatMap(({ memberId, percent }) => percent === null ? [] : [{ memberId, amount: percent }]);
    return { ...b, missedOn, split: exactly.length ? { exactly } : percentages.length ? { percentages } : { equally: rows.map((r) => r.memberId) } };
  });

export function setBillSplit(db: Db, billId: number, split: Split) {
  db.run("DELETE FROM bill_members WHERE bill_id = ?", billId);
  const add = (memberId: number, amount: number | null, percent: number | null) =>
    db.run("INSERT INTO bill_members (bill_id, member_id, amount, percent) VALUES (?, ?, ?, ?)", billId, memberId, amount, percent);
  if ("equally" in split) for (const m of split.equally) add(m, null, null);
  else if ("exactly" in split) for (const s of split.exactly.filter((x) => x.amount)) add(s.memberId, s.amount, null);
  else for (const s of split.percentages.filter((x) => x.amount)) add(s.memberId, null, s.amount);
}

/** Adds an expense for every bill date that has arrived, including ones missed while the server was off. */
const addBill = (db: Db, b: Bill, date: string) =>
  saveExpense(db, { description: b.description, amount: b.amount, payerId: b.payerId, date, shares: shareOut(b.split, b.amount, b.payerId) });

/** Adds a bill that was already paid. `on` is its due date, which says which month it was for. */
export function addPaidBill(db: Db, id: number, on: string, date: string) {
  const b = getBills(db).find((x) => x.id === id);
  if (!b) return "gone";
  if (on !== b.nextOn && on !== b.missedOn) return "added";
  addBill(db, b, on < date ? on : date);
  db.run("UPDATE bills SET last_on = ?, next_on = ? WHERE id = ?", on, on === b.nextOn ? nextMonthly(on, b.day) : b.nextOn, id);
  return "ok";
}

export function postBills(db: Db, date: string) {
  if (!db.get("SELECT 1 FROM bills WHERE next_on <= ?", date)) return;
  db.tx(() => {
    for (const b of getBills(db)) {
      let on = b.nextOn;
      for (; on <= date; on = nextMonthly(on, b.day)) {
        addBill(db, b, on);
        db.run("UPDATE bills SET last_on = ? WHERE id = ?", on, b.id);
      }
      db.run("UPDATE bills SET next_on = ? WHERE id = ?", on, b.id);
    }
  });
}

/** How many days before the end an item counts as running low: three, or fewer for things that go quickly. */
const lowAt = (lastsDays: number) => Math.min(3, Math.floor(lastsDays / 4));

function getSupplies(db: Db, date: string): Supply[] {
  return db.all<{ id: number; name: string; lasts_days: number; stocked_on: string; is_out: number }>("SELECT * FROM supplies").map((s) => {
    const daysLeft = s.is_out ? 0 : Math.max(0, daysBetween(date, addDays(s.stocked_on, s.lasts_days)));
    return { id: s.id, name: s.name, lastsDays: s.lasts_days, stockedOn: s.stocked_on, daysLeft, needed: daysLeft <= lowAt(s.lasts_days), out: !!s.is_out };
  }).sort((a, b) => Number(b.out) - Number(a.out) || a.daysLeft - b.daysLeft || a.name.localeCompare(b.name));
}

/** Items that start running low on exactly this date. */
export const runningLowOn = (db: Db, date: string) =>
  getSupplies(db, date).filter((s) => !s.out && date === addDays(s.stockedOn, s.lastsDays - lowAt(s.lastsDays)));

export function snapshot(db: Db, memberId: number, now: Date, ntfyServer: string): House {
  const date = today(db, now);
  postBills(db, date);
  const h = houseRow(db)!;
  const owed = balances(db);
  const shares = Map.groupBy(
    db.all<Share & { expenseId: number }>("SELECT expense_id AS expenseId, member_id AS memberId, amount FROM shares ORDER BY member_id"),
    (s) => s.expenseId,
  );
  return {
    me: { id: memberId, ntfyTopic: db.get<{ ntfy_topic: string | null }>("SELECT ntfy_topic FROM members WHERE id = ?", memberId)!.ntfy_topic },
    name: h.name, currency: h.currency, timezone: h.timezone, reminderHour: h.reminder_hour,
    today: date, week: weekOf(date), ntfyServer, ledger: h.ledger,
    vision: h.vision_url ? { url: h.vision_url, model: h.vision_model!, hasKey: !!h.vision_key } : null,
    members: db.all<Omit<Member, "isHost" | "active"> & { is_host: number; active: number }>("SELECT * FROM members ORDER BY id")
      .map((m): Member => ({ id: m.id, name: m.name, color: m.color, avatar: m.avatar, isHost: !!m.is_host, active: !!m.active, paypal: m.paypal, venmo: m.venmo, zelle: m.zelle })),
    chores: getChores(db, date),
    expenses: db.all<Omit<Expense, "shares" | "isPayment" | "hasReceipt"> & { isPayment: number; hasReceipt: number }>(`
      SELECT id, description, note, amount, payer_id AS payerId, date, is_payment AS isPayment,
        EXISTS (SELECT 1 FROM receipts WHERE expense_id = expenses.id) AS hasReceipt
      FROM expenses ORDER BY date DESC, id DESC`,
    ).map((e) => ({
      ...e, isPayment: !!e.isPayment, hasReceipt: !!e.hasReceipt,
      shares: (shares.get(e.id) ?? []).map(({ memberId, amount }) => ({ memberId, amount })),
    })),
    balances: [...owed].map(([id, amount]) => ({ memberId: id, amount })),
    transfers: settle(owed), bills: getBills(db), supplies: getSupplies(db, date),
    notes: db.all<Note>("SELECT id, title, body, edited_by AS editedBy, edited_on AS editedOn, revision FROM notes ORDER BY title COLLATE NOCASE, id"),
  };
}
