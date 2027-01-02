import { addDays, localNow } from "../shared/dates.ts";
import type { Db } from "./db.ts";
import { getChores, houseRow, postBills, runningLowOn } from "./house.ts";
import { preferences, queue, yesterday } from "./notifications.ts";
import { sendPush, type Subscription } from "./push.ts";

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
  const settings = preferences(db, memberId);
  const chores = settings.dueToday || settings.overdue ? getChores(db, date) : [];
  const names = (due: string) =>
    chores.filter((c) => c.weeks[0]!.some((t) => t.due === due && t.memberId === memberId && !t.done && !t.missed)).map((c) => c.name).join(", ");
  const dueToday = settings.dueToday && names(date);
  const missed = settings.overdue && names(addDays(date, -1));
  const low = settings.lowSupplies && runningLowOn(db, date).map((s) => s.name).join(", ");
  return [dueToday && `Due today: ${dueToday}`, missed && `Still to do: ${missed}`, low && `Running low: ${low}`].filter(Boolean).join("\n");
}

function scheduleDaily(db: Db, date: string, now: Date) {
  const waiting = db.all<{ id: number }>(`
    SELECT id FROM members WHERE active AND (reminded_on IS NULL OR reminded_on < ?) AND
      (ntfy_topic IS NOT NULL OR EXISTS (SELECT 1 FROM sessions s JOIN push_subscriptions USING (token_hash)
        WHERE s.member_id = members.id AND s.expires_at > ?))`, date, now.getTime());
  // Keep just the date. A retry must reflect chores completed or muted since the first attempt.
  for (const { id } of waiting) db.tx(() => queue(db, id, now, "daily", date));
}

type Delivery = {
  id: number; member: number; kind: string; message: string; attempts: number; topic: string | null;
} & (Subscription | { endpoint: null });

/** Group a burst of changes (e.g. bills posted together) into one alert per destination. */
function digest(messages: Map<string, number>) {
  const lines = Array.from(messages, ([text, count]) => count === 1 ? text : `${text} (×${count})`);
  const message = lines.join("\n");
  // Leave room for Web Push framing, even for houses with hundreds of chores.
  return Buffer.byteLength(message) <= 3800 ? message : `${Array.from(message).slice(0, 900).join("")}… Open Hearth for the rest.`;
}

export async function sendReminders(db: Db, ntfy: Ntfy, now: Date, post: typeof fetch = fetch) {
  const house = houseRow(db);
  if (!house) return;
  const { date, hour } = localNow(house.timezone, now);
  postBills(db, date, now);
  db.run("DELETE FROM alerts WHERE created_at <= ?", yesterday(now));
  if (hour >= house.reminder_hour) scheduleDaily(db, date, now);

  const pending = db.all<Delivery>(`
    SELECT d.id, d.endpoint, d.attempts, a.member_id AS member, a.kind, a.message, m.ntfy_topic AS topic, p.p256dh, p.auth
    FROM deliveries d JOIN alerts a ON a.id = d.alert_id JOIN members m ON m.id = a.member_id
    LEFT JOIN push_subscriptions p ON p.endpoint = d.endpoint LEFT JOIN sessions s ON s.token_hash = p.token_hash
    WHERE m.active AND d.retry_at <= ? AND ((d.endpoint IS NULL AND m.ntfy_topic IS NOT NULL)
      OR (s.member_id = m.id AND s.expires_at > ?)) ORDER BY d.id`, now.getTime(), now.getTime());
  const batches = new Map<string, Delivery[]>();
  for (const item of pending) {
    const key = item.endpoint ?? String(item.member);
    const batch = batches.get(key);
    if (batch) batch.push(item);
    else batches.set(key, [item]);
  }
  const daily = new Map<number, string>();
  await Promise.all(Array.from(batches.values(), async (batch) => {
    const target = batch[0]!;
    const messages = new Map<string, number>();
    for (const item of batch) {
      let text = item.message;
      if (item.kind === "daily") {
        if (text !== date) continue;
        if (!daily.has(item.member)) daily.set(item.member, reminderFor(db, item.member, date));
        text = daily.get(item.member)!;
      }
      if (text) messages.set(text, (messages.get(text) ?? 0) + 1);
    }
    if (messages.size) {
      const message = digest(messages);
      try {
        if (target.endpoint === null) await sendNtfy(ntfy, target.topic!, message);
        else await sendPush(db, target, message, now, post);
      } catch (error) {
        console.error(`Notification for housemate ${target.member} failed:`, error instanceof Error ? error.message : error);
        db.tx(() => {
          for (const item of batch) db.run("UPDATE deliveries SET attempts = attempts + 1, retry_at = ? WHERE id = ?",
            now.getTime() + 60_000 * Math.min(60, 2 ** item.attempts), item.id);
        });
        return;
      }
    }
    db.tx(() => {
      if (batch.some((item) => item.kind === "daily" && item.message === date)) {
        db.run("UPDATE members SET reminded_on = ? WHERE id = ? AND reminded_on IS NOT ?", date, target.member, date);
      }
      for (const item of batch) db.run("DELETE FROM deliveries WHERE id = ?", item.id);
    });
  }));
}
