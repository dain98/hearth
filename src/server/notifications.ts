import { notificationDefaults, type Activity, type Alert, type NotificationPreferences } from "../shared/notifications.ts";
import type { Db } from "./db.ts";

export function preferences(db: Db, member: number): NotificationPreferences {
  const { notifications } = db.get<{ notifications: string }>("SELECT notifications FROM members WHERE id = ?", member)!;
  return { ...notificationDefaults, ...JSON.parse(notifications) };
}

export function setPreferences(db: Db, member: number, edits: Partial<NotificationPreferences>) {
  db.tx(() => {
    db.run("UPDATE members SET notifications = json_patch(notifications, ?) WHERE id = ?", JSON.stringify(edits), member);
    // Muting cancels pending retries, even if the category is turned back on later.
    for (const [kind, enabled] of Object.entries(edits)) {
      if (!enabled) db.run("DELETE FROM alerts WHERE member_id = ? AND kind = ?", member, kind);
    }
  });
}

export const yesterday = (now: Date) => now.getTime() - 86_400_000;

/** Native clients keep their own last-seen id. Never expose another member's inbox. */
export function recentAlerts(db: Db, member: number, now: Date) {
  return db.all<Alert>(`SELECT id, kind, message FROM alerts WHERE member_id = ? AND kind != 'daily' AND created_at > ?
    ORDER BY id DESC LIMIT 30`, member, yesterday(now)).reverse();
}

/** Activity stays pinned to its original routes. Until the first daily success, pick up corrected routes without resetting retries. */
export function queue(db: Db, member: number, now: Date, kind: Activity | "daily", message: string) {
  const daily = kind === "daily" ? db.get<{ id: number }>(
    "SELECT id FROM alerts WHERE member_id = ? AND kind = 'daily' AND message = ?", member, message,
  ) : undefined;
  const { id } = daily ?? db.run("INSERT INTO alerts (member_id, created_at, kind, message) VALUES (?, ?, ?, ?)", member, now.getTime(), kind, message);
  db.run(`INSERT INTO deliveries (alert_id, endpoint)
    SELECT ?, route.endpoint FROM (
      SELECT endpoint FROM push_subscriptions JOIN sessions USING (token_hash) WHERE member_id = ? AND expires_at > ?
      UNION ALL SELECT NULL FROM members WHERE id = ? AND ntfy_topic IS NOT NULL
    ) AS route WHERE NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.alert_id = ? AND d.endpoint IS route.endpoint)`,
    id, member, now.getTime(), member, id);
}

/** Called inside the action's transaction. No household names, amounts or note contents on lock screens or public topics. */
export function notify(db: Db, actor: number | null, now: Date, kind: Activity, message: string, involved?: ReadonlySet<number>) {
  const members = db.all<{ id: number }>("SELECT id FROM members WHERE active AND id IS NOT ? AND json_extract(notifications, ?) = 1", actor, `$.${kind}`);
  for (const { id } of members) {
    if (!involved || involved.has(id)) queue(db, id, now, kind, message);
  }
}
