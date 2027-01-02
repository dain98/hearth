import type { Share, Split, Transfer } from "./money.ts";
import type { Alert, NotificationPreferences } from "./notifications.ts";
import type { PayDetails } from "./pay.ts";
import type { Schedule, TurnBy } from "./schedule.ts";

export type Member = PayDetails & { id: number; name: string; color: string; /** A small square JPEG in base64. */ avatar: string | null; isHost: boolean; active: boolean };
export type Turn = {
  due: string; memberId: number; done: boolean;
  /** Overdue, and still theirs until the next turn is due. */
  late: boolean;
  /** Never done, and the next turn has since come round. */
  missed: boolean;
  /** Can be ticked or unticked now. */
  open: boolean;
};
export type Chore = {
  revision: number;
  id: number; name: string; schedule: Schedule; turnBy: TurnBy;
  /** Housemate ids in order; the first has the turn now running. */
  rotation: number[];
  /** Turns in this week and the three after it. A late turn from before comes first in this week. */
  weeks: Turn[][];
  /** Turns after those four weeks, far enough ahead to include everyone in the rotation. */
  later: Turn[];
  /** The next turn that isn't done. */
  next: Turn;
};
export type Expense = {
  revision: number;
  id: number; description: string; note: string; amount: number; payerId: number; date: string;
  isPayment: boolean; hasReceipt: boolean; shares: Share[];
};
export type PaymentItem = Pick<Expense, "id" | "revision" | "description" | "date" | "amount"> & { share: number };
export type Bill = {
  revision: number;
  id: number; description: string; note: string; amount: number; payerId: number; day: number; nextOn: string; split: Split;
};
export type Supply = { id: number; revision: number; name: string; lastsDays: number; stockedOn: string; daysLeft: number; needed: boolean; out: boolean };
/** `revision` goes up with every edit, so an edit made from an older copy can be refused. */
export type Note = { id: number; title: string; body: string; editedBy: number; editedOn: string; revision: number };

export type House = {
  /** Changes on every visible write, including edits that don't add ledger entries. */
  version: number;
  moreExpenses: boolean;
  me: { id: number; ntfyTopic: string | null; notifications?: NotificationPreferences; alerts?: Alert[] };
  name: string; currency: string; timezone: string; reminderHour: number;
  today: string; week: number; ntfyServer: string;
  /** Goes up with every expense or payment added, and never back down. */
  ledger: number;
  /** The model that reads receipts, or null to read them in the browser. */
  vision: { url: string; model: string; hasKey: boolean } | null;
  members: Member[]; chores: Chore[];
  expenses: Expense[]; balances: { memberId: number; amount: number }[]; transfers: Transfer[]; bills: Bill[];
  supplies: Supply[]; notes: Note[];
};
/** `sure` is false when a service lists its models without saying which can read images. */
export type VisionModels = { sure: boolean; models: { id: string; name: string }[] };
export type Session = { needsSetup: boolean; needsCode: boolean; signedIn: boolean };
export type Invite = { houseName: string; resetFor: string | null; takenColors: string[] };

/** What someone gives back when they're handed a turn: their next one after it. */
export const turnInReturn = (chore: Chore, given: Turn, to: number) =>
  [...chore.weeks.flat(), ...chore.later].find((t) => t.due > given.due && !t.done && t.memberId === to);
