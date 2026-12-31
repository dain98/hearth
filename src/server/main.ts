import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp } from "./app.ts";
import { createInvite } from "./auth.ts";
import { lockHouse, manageData } from "./backup.ts";
import { Db } from "./db.ts";
import { houseRow } from "./house.ts";
import { sendReminders } from "./reminders.ts";

const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
const onRailway = !!process.env.RAILWAY_ENVIRONMENT_ID;
if (onRailway && !volume) {
  console.error("Hearth needs somewhere to keep its data, or every deploy would erase the house. Attach a volume to this service in Railway, mounted at /data, then deploy again.");
  process.exit(1);
}
const path = volume ? join(volume, "hearth.db") : process.env.HEARTH_DB ?? "data/hearth.db";
const [, , command, file] = process.argv;
if (command && command !== "reset-password") {
  try {
    if (!file || process.argv.length !== 4 || (command !== "backup" && command !== "restore" && command !== "export")) {
      throw new Error("Usage: node dist/server.js backup|restore|export <path>");
    }
    await manageData(path, command, file);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
  process.exit(0);
}

lockHouse(path, false);
const db = new Db(path);

if (command === "reset-password") {
  const m = db.get<{ id: number }>("SELECT id FROM members WHERE active AND name = ?", file ?? "");
  if (!m) {
    console.error("Usage: reset-password <housemate's name>. No active housemate has that name.");
    process.exit(1);
  }
  console.log(`Open this path on your Hearth address within a week: ${createInvite(db, m.id, Date.now())}`);
  process.exit(0);
}

const ntfy = { url: process.env.HEARTH_NTFY_URL ?? "https://ntfy.sh", token: process.env.HEARTH_NTFY_TOKEN };
// On Railway a new house is on the public internet at once, so there is always a code.
const setupCode = process.env.HEARTH_SETUP_CODE || (onRailway ? randomBytes(5).toString("hex") : undefined);
const app = createApp(db, { ntfy, setupCode });
app.use("/assets/*", async (c, next) => {
  await next();
  if (c.res.ok) c.header("cache-control", "public, max-age=31536000, immutable");
});
// Without this, browsers may keep a page that points at the previous version's files.
app.use("*", async (c, next) => {
  await next();
  if (c.res.headers.get("content-type")?.startsWith("text/html")) c.header("cache-control", "no-cache");
});
app.use("*", serveStatic({ root: "dist/web" }));
app.get("*", serveStatic({ path: "dist/web/index.html" }));

const port = Number(process.env.PORT ?? 4870);
const server = serve({ fetch: app.fetch, port }, () => {
  console.log(`Hearth is listening on port ${port}`);
  if (setupCode && !houseRow(db)) console.log(`Open Hearth to set up your house. Setup code: ${setupCode}`);
});

let sending = false;
const tick = async () => {
  if (sending) return;
  sending = true;
  try { await sendReminders(db, ntfy, new Date()); } catch (e) { console.error("Reminder run failed:", e); } finally { sending = false; }
};
void tick();
const timer = setInterval(tick, 60_000);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    clearInterval(timer);
    server.close(() => process.exit(0));
    // An open connection would hold up the exit, and with it a restart that needs the port.
    setTimeout(() => process.exit(0), 100);
  });
}
