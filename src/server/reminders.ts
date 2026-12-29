import { addDays, localNow } from "../shared/dates.ts";
import type { Db } from "./db.ts";
import { getChores, houseRow, postBills, runningLowOn } from "./house.ts";

export type Ntfy = { url: string; token?: string };

/** The title never names the house: people use their address, and topics on a public server can be guessed. */
export async function sendNtfy(ntfy: Ntfy, topic: string, message: string) {
  const res = await fetch(ntfy.url, {
    method: "POST",
    headers: ntfy.token ? { authorization: `Bearer ${ntfy.token}` } : {},
    body: JSON.stringify({ topic, title: "Hearth", message }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`ntfy answered ${res.status}`);
}

/** What to tell one housemate today: chores on their due day and the day after, supplies once as they run low. */
export function reminderFor(db: Db, memberId: number, date: string) {
  const chores = getChores(db, date);
  const names = (due: string) =>
    chores.filter((c) => c.weeks[0]!.some((t) => t.due === due && t.memberId === memberId && !t.done && !t.missed)).map((c) => c.name).join(", ");
  const dueToday = names(date);
  const missed = names(addDays(date, -1));
  const low = runningLowOn(db, date).map((s) => s.name).join(", ");
  return [dueToday && `Due today: ${dueToday}`, missed && `Still to do: ${missed}`, low && `Running low: ${low}`].filter(Boolean).join("\n");
}

export async function sendReminders(db: Db, ntfy: Ntfy, now: Date) {
  const house = houseRow(db);
  if (!house) return;
  const { date, hour } = localNow(house.timezone, now);
  postBills(db, date);
  if (hour < house.reminder_hour) return;
  const waiting = db.all<{ id: number; ntfy_topic: string }>(
    "SELECT id, ntfy_topic FROM members WHERE active AND ntfy_topic IS NOT NULL AND (reminded_on IS NULL OR reminded_on < ?)", date,
  );
  for (const m of waiting) {
    const message = reminderFor(db, m.id, date);
    try {
      if (message) await sendNtfy(ntfy, m.ntfy_topic, message);
      db.run("UPDATE members SET reminded_on = ? WHERE id = ?", date, m.id);
    } catch (e) {
      console.error(`Reminder for housemate ${m.id} failed, will retry:`, e instanceof Error ? e.message : e);
    }
  }
}
