import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp } from "./app.ts";
import { createInvite } from "./auth.ts";
import { Db } from "./db.ts";
import { sendReminders } from "./reminders.ts";

const db = new Db(process.env.HEARTH_DB ?? "data/hearth.db");

if (process.argv[2] === "reset-password") {
  const m = db.get<{ id: number }>("SELECT id FROM members WHERE active AND name = ?", process.argv[3] ?? "");
  if (!m) {
    console.error("Usage: reset-password <housemate's name>. No active housemate has that name.");
    process.exit(1);
  }
  console.log(`Open this path on your Hearth address within a week: ${createInvite(db, m.id, Date.now())}`);
  process.exit(0);
}

const ntfy = { url: process.env.HEARTH_NTFY_URL ?? "https://ntfy.sh", token: process.env.HEARTH_NTFY_TOKEN };
const app = createApp(db, { ntfy });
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
const server = serve({ fetch: app.fetch, port }, () => console.log(`Hearth is listening on port ${port}`));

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
