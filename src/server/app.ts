import { randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { tooAlike, tooDark } from "../shared/colors.ts";
import { daysBetween, firstMonthly } from "../shared/dates.ts";
import { ALL, currencyDigits, settle, shareOut, splitEqually, type Split } from "../shared/money.ts";
import { notificationDefaults, type NotificationPreferences } from "../shared/notifications.ts";
import { modelAddress } from "../shared/vision.ts";
import { turnInReturn, type Invite, type Session } from "../shared/types.ts";
import { checkPassword, createInvite, createSession, hashPassword, hashToken, SESSION_DAYS } from "./auth.ts";
import type { Db } from "./db.ts";
import * as house from "./house.ts";
import { capture, history, paymentConflict, record, saveReceipt, undo } from "./history.ts";
import { notify, setPreferences } from "./notifications.ts";
import { devicesOf, isPushService, publicKey, sendPush } from "./push.ts";
import { sendNtfy, type Ntfy } from "./reminders.ts";
import { listModels, readReceipt } from "./vision.ts";

type Env = { Variables: { me: number } };
type MemberRow = { id: number; name: string; color: string; password_hash: string; is_host: number };

const fail = (status: 400 | 401 | 403 | 404 | 409 | 415 | 429 | 502 | 503, message: string) => new HTTPException(status, { message });

const text = (label: string, max = 80) => z.string().trim().min(1, `${label} is empty.`).max(max, `${label} is too long.`);
const password = z.string().min(8, "Use a password of at least 8 characters.").max(200, "That password is too long.");
const color = z.string().regex(/^#[0-9a-f]{6}$/i, "Pick a colour.").toLowerCase().refine((c) => !tooDark(c), "That colour is too dark to see. Pick a lighter one.");
const amount = z.int("Enter an amount.").min(1, "Enter an amount above zero.").max(1e11, "That amount is too large.");
const date = z.iso.date("Enter a date.").refine((d) => d >= "2000-01-01" && d < "2100-01-01", "Enter a date in this century.");
const id = z.int();
const ids = z.array(id).min(1, "Pick at least one housemate.").max(50).refine((a) => new Set(a).size === a.length, "Each housemate can be listed once.");
const timezone = z.string().refine((tz) => { try { return !!new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { return false; } }, "That timezone isn't recognised.");
const currency = z.string().refine((c) => Intl.supportedValuesOf("currency").includes(c), "That currency isn't recognised.");

const person = z.object({ name: text("Your name", 24), color, password });
const setupInput = person.extend({ houseName: text("The house name", 40), currency, timezone, code: z.string().trim().max(200).default("") });
const loginInput = z.object({ name: z.string().trim(), password: z.string().max(200) });
const houseInput = z.object({ currency, name: text("The house name", 40), timezone, reminderHour: z.int().min(0).max(23) });
const notificationInput = z.partialRecord(z.enum(Object.keys(notificationDefaults) as (keyof NotificationPreferences)[]), z.boolean());
/** A photo as base64, null to remove it, or absent to leave it as it is. */
const photo = (max: number) => z.base64().max(max, "That photo is too large.").refine((b) => b.startsWith("/9j/"), "Photos have to be JPEGs.").nullable().optional();
const visionService = z.object({
  url: z.string().trim().max(300).regex(/^https?:\/\//i, "The address has to start with http:// or https://").refine((u) => URL.canParse(u), "That address isn't valid.")
    .transform(modelAddress),
  key: z.string().trim().max(400).regex(/^[\x21-\x7e]*$/, "That API key has characters it can't have. Copy it again.").optional(),
});
const visionInput = visionService.extend({ model: text("The model's name", 120) });
const scanInput = z.object({ image: photo(5_500_000).pipe(z.string("Send a photo.")), provider: z.string(), currency: currency.optional(), sample: z.boolean().default(false) });
const meInput = z.object({
  // Optional, because a tab left open from before names could be changed doesn't send it.
  name: person.shape.name.optional(),
  color, avatar: photo(60_000),
  ntfyTopic: z.string().trim().regex(/^[\w-]{0,64}$/, "A topic can only use letters, numbers, dashes and underscores.").transform((t) => t || null),
  // Pasted links and @names are accepted, but only the username is kept.
  paypal: z.string().trim().transform((s) => s.replace(/^(?:https?:\/\/)?(?:www\.)?paypal\.(?:me|com\/paypalme)\//i, "").replace(/^@|\/.*$/g, ""))
    .pipe(z.string().regex(/^[a-z0-9]{0,20}$/i, "That isn't a PayPal.Me name. It's the part after paypal.me/")).transform((s) => s || null),
  venmo: z.string().trim().transform((s) => s.replace(/^(?:https?:\/\/)?(?:www\.|account\.)?venmo\.com\/(?:u\/)?/i, "").replace(/^@|[/?].*$/g, ""))
    .pipe(z.string().regex(/^[\w-]{0,30}$/, "That isn't a Venmo username. It's the name after the @")).transform((s) => s || null),
  zelle: z.string().trim().max(100).regex(/^$|^[^\s@]+@[^\s@]+\.[^\s@]+$|^\+?1?[\s().-]*\d{3}[\s().-]*\d{3}[\s.-]*\d{4}$/, "Enter the email or US phone number you use for Zelle.").transform((s) => s || null),
  newPassword: password.optional(),
  currentPassword: z.string().max(200).optional(),
}).partial();
const every = z.int().min(1, "Enter how often it repeats.").max(52, "Enter 52 or less.");
const schedule = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("week"), every, days: z.array(z.int().min(0).max(6)).min(1, "Pick at least one day.").transform((d) => [...new Set(d)].sort()) }),
  z.object({ kind: z.literal("day"), every, day: z.int().min(1).max(31) }),
  z.object({ kind: z.literal("nth"), every, nth: z.union([z.int().min(1).max(4), z.literal(-1)]), weekday: z.int().min(0).max(6) }),
]);
const choreInput = z.object({ name: text("The chore's name", 40), schedule, turnBy: z.enum(["time", "period"]), rotation: ids, startOn: date.optional() });
const turnInput = z.union([z.object({ done: z.boolean() }), z.object({ memberId: id, swap: z.boolean().default(false) })]);
const shares = z.array(z.object({ memberId: id, amount: z.int().min(0) })).min(1).max(50);
const split = z.union([z.object({ equally: ids }), z.object({ exactly: shares })]);
/** Left out by pages opened before notes existed, which mustn't clear one. */
const moneyNote = z.string().trim().max(500, "The note is too long.").optional();
const expenseInput = z.object({
  description: text("The description"), note: moneyNote, amount, payerId: id, date, receipt: photo(5_500_000), split, members: ids.optional(), currency: currency.optional(),
});
/** `after` is the ledger number on the sender's screen when they started. */
const paymentInput = z.object({
  from: id, to: id, amount, after: id, note: moneyNote, currency: currency.optional(),
  items: z.array(z.object({ id, revision: id, amount })).min(1).optional(),
});
const billInput = z.object({ description: text("The description"), note: moneyNote, amount, payerId: id, day: z.int().min(1).max(31), members: ids.optional(), split: z.union([split, z.object({ percentages: shares })]) });
const MAX_DAYS = 730;
const noteInput = z.object({ title: text("The title", 80), body: z.string().max(5000, "The note is too long.") });
const expenseNoteInput = z.object({ note: z.string().trim().max(500, "The note is too long.") });
const supplyInput = z.object({ name: text("The item's name", 40), lastsDays: z.int("Enter a number of days.").min(1, "It has to last at least a day.").max(MAX_DAYS, "Enter two years or less.") });
const boughtInput = z.object({ amount: amount.nullable(), members: ids.optional() });
const pushInput = z.object({
  endpoint: z.string().max(1000).refine(isPushService, "This browser's notification service isn't one Hearth can use."),
  // A point on the curve, uncompressed, and 16 random bytes.
  keys: z.object({ p256dh: z.string().regex(/^B[\w-]{86}=?$/), auth: z.string().regex(/^[\w-]{22}(==)?$/) }, "This browser's notification keys aren't valid."),
});

export function createApp(db: Db, { ntfy, setupCode, clock = () => new Date(), post = fetch }: { ntfy: Ntfy; setupCode?: string; clock?: () => Date; post?: typeof fetch }) {
  const app = new Hono<Env>();
  const failures = new Map<string, { count: number; until: number }>();

  /** Allows ten tries in 15 minutes. Counted before the check, so parallel guesses can't slip past the limit. */
  const countTry = (key: string, message: string) => {
    const time = clock().getTime();
    // The oldest come first, so this can stop at the first one still running.
    for (const [k, f] of failures) {
      if (f.until >= time) break;
      failures.delete(k);
    }
    const past = failures.get(key) ?? { count: 0, until: time + 15 * 60_000 };
    if (past.count >= 10) throw fail(429, message);
    failures.set(key, { ...past, count: past.count + 1 });
  };
  /** Takes back a try that turned out right. Earlier wrong ones still count. */
  const uncountTry = (key: string) => {
    const past = failures.get(key);
    if (past) past.count--;
  };
  const read = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> => {
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    // A slow request body can outlive a sign-out, password reset or removal.
    if (c.get("me") && sessionMember(c) !== c.get("me")) throw fail(401, "Sign in again to continue.");
    if (!parsed.success) throw fail(400, parsed.error.issues[0]!.message);
    return parsed.data;
  };
  const param = (c: Context, name = "id") => {
    const n = Number(c.req.param(name));
    if (!Number.isSafeInteger(n)) throw fail(404, "That no longer exists.");
    return n;
  };
  const found = (ok: unknown) => { if (!ok) throw fail(404, "That no longer exists. Someone may have removed it."); };
  const member = (memberId: number) => db.get<MemberRow>("SELECT * FROM members WHERE id = ? AND active", memberId);
  const needActive = (memberIds: number[]) => {
    const active = new Set(house.activeIds(db));
    if (!memberIds.every((m) => active.has(m))) throw fail(400, "One of those housemates has left.");
  };
  const needKnown = (memberIds: number[]) => {
    if (!memberIds.every((m) => db.get("SELECT 1 FROM members WHERE id = ?", m))) throw fail(400, "One of those housemates doesn't exist.");
  };
  const needHost = (c: Context<Env>) => { if (!member(c.get("me"))!.is_host) throw fail(403, "Only the host can do that."); };
  const needFree = (name: string | null, wanted: string, except = 0) => {
    if (name !== null && db.get("SELECT 1 FROM members WHERE active AND name = ? AND id != ?", name, except)) throw fail(409, "Someone here already uses that name.");
    const clash = db.all<{ name: string; color: string }>("SELECT name, color FROM members WHERE active AND id != ?", except).find((m) => tooAlike(m.color, wanted));
    if (clash) throw fail(409, `That's too close to ${clash.name}'s colour. Pick another.`);
  };
  // Browsers share cookies between ports and won't let a plain HTTP page replace a secure one,
  // so HTTP and HTTPS each get their own name. Browsers only accept __Host- cookies over HTTPS.
  const isHttps = (c: Context) => c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https:");
  const cookieName = (c: Context) => isHttps(c) ? "__Host-hearth" : "hearth-http";
  const signIn = (c: Context, memberId: number) =>
    setCookie(c, cookieName(c), createSession(db, memberId, clock().getTime()), {
      httpOnly: true, sameSite: "Strict", path: "/", maxAge: SESSION_DAYS * 86_400,
      secure: isHttps(c),
    });
  const now = () => house.today(db, clock());
  const state = (c: Context<Env>) => {
    const me = c.get("me");
    const time = clock();
    if (sessionMember(c) !== me) throw fail(401, "Sign in again to continue.");
    if (c.req.method === "GET" && c.req.header("if-none-match")) {
      const today = house.today(db, time);
      house.postBills(db, today, time);
      const tag = `"${me}:${house.houseRow(db)!.version}:${today}"`;
      if (c.req.header("if-none-match") === tag) return c.body(null, 304, { etag: tag });
    }
    const h = house.snapshot(db, me, time, ntfy.url);
    return c.json(h, 200, { etag: `"${me}:${h.version}:${h.today}"` });
  };
  const unchanged = (c: Context, table: "expenses" | "chores" | "bills" | "supplies") => {
    const row = db.get<{ revision: number }>(`SELECT revision FROM ${table} WHERE id = ?`, param(c));
    found(row);
    if (c.req.header("if-match") !== `"${row!.revision}"`) throw fail(409, "This changed while you had it open. Close it and open the latest version.");
  };
  const sameMembers = (seen?: number[]) => {
    if (seen && seen.join() !== house.activeIds(db).join()) throw fail(409, "The housemates have changed. Open this again to check the split.");
  };
  // Keep the operation and its effect together. A lost response mustn't charge the house twice.
  const once = (c: Context<Env>, input: unknown, write: () => void) => {
    const key = c.req.header("idempotency-key");
    if (!key || !/^[\w-]{1,128}$/.test(key)) throw fail(400, "Update or refresh Hearth before recording this purchase or payment.");
    const me = c.get("me");
    const fingerprint = hashToken(JSON.stringify([c.req.path, input]));
    db.tx(() => {
      const prior = db.get<{ fingerprint: string }>("SELECT fingerprint FROM operations WHERE member_id = ? AND key = ?", me, key);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw fail(409, "The original purchase was saved. Check Money before adding another.");
        return;
      }
      write();
      db.run("INSERT INTO operations VALUES (?, ?, ?)", me, key, fingerprint);
    });
    return state(c);
  };

  app.onError((e, c) => {
    if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
    console.error(e);
    return c.json({ error: "Something broke on the server. Its log has the details." }, 500);
  });

  // No Strict-Transport-Security: it covers every port on a hostname, and could cut off other things served there over HTTP.
  // The receipt reader is WebAssembly, and photos are shown from data: addresses.
  app.use("*", async (c, next) => {
    await next();
    c.header("content-security-policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    c.header("x-content-type-options", "nosniff");
  });

  // Other sites can't send JSON here without a CORS preflight, which is never granted.
  app.use("/api/*", bodyLimit({ maxSize: 6 * 1024 * 1024, onError: () => { throw fail(400, "That's too large to send."); } }), async (c, next) => {
    if (c.req.method !== "GET" && !c.req.header("content-type")?.startsWith("application/json")) throw fail(415, "Send JSON.");
    c.header("cache-control", "no-store");
    await next();
  });

  const sessionMember = (c: Context) => {
    const token = getCookie(c, cookieName(c));
    return token && db.get<{ id: number }>(
      "SELECT m.id FROM sessions s JOIN members m ON m.id = s.member_id WHERE s.token_hash = ? AND s.expires_at > ? AND m.active", hashToken(token), clock().getTime(),
    )?.id;
  };

  app.get("/api/session", (c) => c.json<Session>({ needsSetup: !house.houseRow(db), needsCode: !!setupCode, signedIn: !!sessionMember(c) }));

  app.post("/api/setup", async (c) => {
    const input = await read(c, setupInput);
    const needNoHouse = () => { if (house.houseRow(db)) throw fail(409, "This house is already set up. Sign in instead."); };
    needNoHouse();
    if (setupCode) {
      countTry("setup code", "Too many tries. Wait 15 minutes.");
      if (hashToken(input.code) !== hashToken(setupCode)) throw fail(403, "That setup code isn't right.");
    }
    const hash = await hashPassword(input.password);
    const memberId = db.tx(() => {
      needNoHouse();
      db.run("INSERT INTO house (id, name, currency, timezone, reminder_hour) VALUES (1, ?, ?, ?, 18)", input.houseName, input.currency, input.timezone);
      return db.run("INSERT INTO members (name, color, password_hash, is_host) VALUES (?, ?, ?, 1)", input.name, input.color, hash).id;
    });
    signIn(c, memberId);
    return c.json({});
  });

  // Checking a password is slow on purpose. One at a time, with a short line, a flood of made-up names
  // can't tie up the server or fill the list of tries, and sign-in works again as soon as it stops.
  let line: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  const inLine = async <T>(work: () => Promise<T>) => {
    if (waiting >= 20) throw fail(503, "Hearth is busy. Try again in a moment.");
    waiting++;
    const turn = line.then(work).finally(() => { waiting--; });
    line = turn.catch(() => {});
    return turn;
  };
  const nobody = hashPassword(randomUUID());
  app.post("/api/login", async (c) => {
    const input = await read(c, loginInput);
    // Names nobody has are counted and checked like real ones, so an answer never tells a stranger who lives here.
    // Hashed, so an enormous name takes no more room than a short one. Only A to Z ignore case, as in the database.
    const key = `sign-in ${hashToken(input.name.replace(/[A-Z]/g, (l) => l.toLowerCase()))}`;
    return inLine(async () => {
      countTry(key, "Too many tries. Wait 15 minutes, or ask the host for a reset link.");
      const m = db.get<MemberRow>("SELECT * FROM members WHERE active AND name = ?", input.name);
      const right = await checkPassword(input.password, m?.password_hash ?? await nobody);
      if (!m || !right || member(m.id)?.password_hash !== m.password_hash) throw fail(401, "That name and password don't match.");
      uncountTry(key);
      signIn(c, m.id);
      return c.json({});
    });
  });

  const invite = (c: Context) => {
    const row = db.get<{ token_hash: string; member_id: number | null }>(
      "SELECT * FROM invites WHERE token_hash = ? AND expires_at > ?", hashToken(c.req.param("token")!), clock().getTime(),
    );
    if (!row) throw fail(404, "This link has expired or was already used. Ask the host for a new one.");
    return row;
  };

  app.get("/api/invites/:token", (c) => {
    const row = invite(c);
    return c.json<Invite>({
      houseName: house.houseRow(db)!.name,
      resetFor: row.member_id === null ? null : member(row.member_id)?.name ?? null,
      takenColors: db.all<{ color: string }>("SELECT color FROM members WHERE active").map((m) => m.color),
    });
  });

  app.post("/api/invites/:token", async (c) => {
    const isReset = invite(c).member_id !== null;
    const input = isReset ? { ...(await read(c, z.object({ password }))), name: "", color: "" } : await read(c, person);
    const hash = await hashPassword(input.password);
    const memberId = db.tx(() => {
      const row = invite(c);
      db.run("DELETE FROM invites WHERE token_hash = ?", row.token_hash);
      if (row.member_id !== null) {
        found(db.run("UPDATE members SET password_hash = ? WHERE id = ? AND active", hash, row.member_id).changes);
        db.run("DELETE FROM sessions WHERE member_id = ?", row.member_id);
        db.run("DELETE FROM invites WHERE member_id = ?", row.member_id);
        return row.member_id;
      }
      needFree(input.name, input.color);
      const joined = db.run("INSERT INTO members (name, color, password_hash, is_host) VALUES (?, ?, ?, 0)", input.name, input.color, hash).id;
      house.joinRotations(db, joined, now());
      return joined;
    });
    signIn(c, memberId);
    return c.json({});
  });

  // Everything below needs a signed-in housemate, and answers with the whole house.
  app.use("/api/*", async (c, next) => {
    const me = sessionMember(c);
    if (!me) throw fail(401, "Sign in again to continue.");
    const expected = c.req.header("x-hearth-member");
    if (expected && expected !== String(me)) throw fail(409, "You're signed in as someone else. Refresh before continuing.");
    c.set("me", me);
    await next();
  });

  app.get("/api/house", state);

  app.post("/api/logout", (c) => {
    db.run("DELETE FROM sessions WHERE token_hash = ?", hashToken(getCookie(c, cookieName(c))!));
    deleteCookie(c, cookieName(c), { path: "/", secure: isHttps(c) });
    return c.json({});
  });

  app.put("/api/house", async (c) => {
    needHost(c);
    const h = await read(c, houseInput);
    const { currency: from } = house.houseRow(db)!;
    // Amounts are stored in the smallest unit, so 10.00 only stays 10.00 where the decimals match.
    if (currencyDigits(h.currency) !== currencyDigits(from) && db.get("SELECT 1 FROM expenses UNION ALL SELECT 1 FROM bills")) {
      throw fail(409, `${from} and ${h.currency} don't use the same decimal places, so you can only switch before adding any spending or bills.`);
    }
    db.run("UPDATE house SET name = ?, currency = ?, timezone = ?, reminder_hour = ?", h.name, h.currency, h.timezone, h.reminderHour);
    return state(c);
  });

  /** A saved key only ever goes back to the address it was entered for. */
  const keyFor = (v: { url: string; key?: string }) => {
    if (v.key !== undefined) return v.key || null;
    const saved = house.houseRow(db)!;
    return saved.vision_url === v.url ? saved.vision_key : null;
  };
  app.put("/api/house/vision", async (c) => {
    needHost(c);
    const v = await read(c, visionInput);
    db.run("UPDATE house SET vision_url = ?, vision_model = ?, vision_key = ?", v.url, v.model, keyFor(v));
    return state(c);
  });
  app.post("/api/house/vision/models", async (c) => {
    needHost(c);
    const v = await read(c, visionService);
    return c.json(await listModels(v.url, keyFor(v)).catch((e: Error) => { throw fail(502, e.message); }));
  });
  app.delete("/api/house/vision", (c) => {
    needHost(c);
    db.run("UPDATE house SET vision_url = NULL, vision_model = NULL, vision_key = NULL");
    return state(c);
  });
  const checkCurrency = (expected: string | undefined, current: string, entry: "expense" | "payment" = "expense") => {
    if (expected && expected !== current) throw fail(409, `The house currency changed to ${current}. Reopen the ${entry} and check the amount.`);
  };
  app.post("/api/receipts/read", async (c) => {
    const { image, provider, sample, currency } = await read(c, scanInput);
    const h = house.houseRow(db)!;
    checkCurrency(currency, h.currency);
    if (!h.vision_url || provider !== h.vision_url) throw fail(409, "Receipt scanning settings changed. Check the service before scanning again.");
    // The sample's total has no decimals, so it's read the same way in any currency.
    const facts = await readReceipt({ url: h.vision_url, model: h.vision_model!, key: h.vision_key }, image, sample ? "JPY" : h.currency, now()).catch((e: Error) => {
      console.error("Receipt model:", e.message);
      throw fail(502, e.message);
    });
    return c.json(facts);
  });

  app.put("/api/me", async (c) => {
    const input = await read(c, meInput);
    const me = member(c.get("me"))!;
    let hash = me.password_hash;
    if (input.newPassword) {
      const key = `new password ${me.id}`;
      countTry(key, "Too many tries. Wait 15 minutes, or ask the host for a reset link.");
      if (!(await checkPassword(input.currentPassword ?? "", hash))) throw fail(400, "Your current password doesn't match.");
      uncountTry(key);
      hash = await hashPassword(input.newPassword);
    }
    db.tx(() => {
      if (sessionMember(c) !== me.id || member(me.id)?.password_hash !== me.password_hash) throw fail(401, "Sign in again to continue.");
      if (input.name !== undefined || input.color !== undefined) needFree(input.name ?? null, input.color ?? me.color, me.id);
      const fields = { name: input.name, color: input.color, avatar: input.avatar, ntfy_topic: input.ntfyTopic, paypal: input.paypal, venmo: input.venmo, zelle: input.zelle, password_hash: input.newPassword ? hash : undefined };
      const changes = Object.entries(fields).filter((pair): pair is [string, string | null] => pair[1] !== undefined);
      if (changes.length) db.run(`UPDATE members SET ${changes.map(([field]) => `${field} = ?`).join(", ")} WHERE id = ?`, ...changes.map(([, value]) => value), me.id);
      if (input.newPassword) {
        db.run("DELETE FROM sessions WHERE member_id = ? AND token_hash != ?", me.id, hashToken(getCookie(c, cookieName(c))!));
        db.run("DELETE FROM invites WHERE member_id = ?", me.id);
      }
    });
    return state(c);
  });

  app.put("/api/me/notifications", async (c) => {
    const edits = await read(c, notificationInput);
    const me = c.get("me");
    if (sessionMember(c) !== me) throw fail(401, "Sign in again to continue.");
    setPreferences(db, me, edits);
    return state(c);
  });

  app.post("/api/me/test-reminder", async (c) => {
    const { ntfy_topic } = db.get<{ ntfy_topic: string | null }>("SELECT ntfy_topic FROM members WHERE id = ?", c.get("me"))!;
    if (!ntfy_topic) throw fail(400, "Save a topic first.");
    await sendNtfy(ntfy, ntfy_topic, "Reminders from the house will look like this.").catch((e) => {
      console.error("Test reminder failed:", e);
      throw fail(502, `Couldn't reach ${ntfy.url}. Check the server's ntfy settings.`);
    });
    return state(c);
  });

  const sessionHash = (c: Context) => hashToken(getCookie(c, cookieName(c))!);
  const myDevice = (c: Context) => db.get<{ endpoint: string }>("SELECT endpoint FROM push_subscriptions WHERE token_hash = ?", sessionHash(c))?.endpoint ?? null;
  app.get("/api/push", (c) => c.json({ key: publicKey(db), endpoint: myDevice(c) }));
  app.put("/api/push", async (c) => {
    const { endpoint, keys } = await read(c, pushInput);
    db.run("INSERT OR REPLACE INTO push_subscriptions (token_hash, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)", sessionHash(c), endpoint, keys.p256dh, keys.auth);
    return c.json({});
  });
  app.delete("/api/push", (c) => {
    db.run("DELETE FROM push_subscriptions WHERE token_hash = ?", sessionHash(c));
    return c.json({});
  });
  app.post("/api/push/test", async (c) => {
    const endpoint = myDevice(c);
    const device = devicesOf(db, c.get("me"), clock()).find((d) => d.endpoint === endpoint);
    if (!device) throw fail(400, "Turn on reminders for this device first.");
    await sendPush(db, device, "Reminders from the house will look like this.", clock(), post).catch((e) => {
      console.error("Test notification failed:", e);
      throw fail(502, "The notification service didn't accept a test. The server's log says why.");
    });
    return c.json({});
  });

  app.post("/api/invites", (c) => {
    needHost(c);
    return c.json({ path: createInvite(db, null, clock().getTime()) });
  });

  app.post("/api/members/:id/reset", (c) => {
    needHost(c);
    found(member(param(c)));
    return c.json({ path: createInvite(db, param(c), clock().getTime()) });
  });

  app.delete("/api/members/:id", (c) => {
    needHost(c);
    const leaving = member(param(c));
    found(leaving);
    const { id: leavingId, name } = leaving!;
    if (leavingId === c.get("me")) throw fail(400, "The host can't leave the house.");
    house.postBills(db, now(), clock());
    db.tx(() => {
      if (house.balances(db).get(leavingId)) throw fail(409, `Settle up with ${name} first, under Money.`);
      const bill = db.get<{ description: string }>("SELECT description FROM bills WHERE payer_id = ?", leavingId);
      if (bill) throw fail(409, `${name} pays the ${bill.description} bill. Choose another payer first, under Money.`);
      const shared = db.get<{ description: string }>(`
        SELECT description FROM bills b JOIN bill_members s ON s.bill_id = b.id
        WHERE s.member_id = ? AND (s.amount IS NOT NULL OR (SELECT COUNT(*) FROM bill_members WHERE bill_id = b.id) = 1)`, leavingId);
      if (shared) throw fail(409, `${name} has a set share of the ${shared.description} bill. Split it without them first, under Money.`);
      db.run("UPDATE members SET active = 0, ntfy_topic = NULL, avatar = NULL, paypal = NULL, venmo = NULL, zelle = NULL WHERE id = ?", leavingId);
      db.run("DELETE FROM sessions WHERE member_id = ?", leavingId);
      db.run("DELETE FROM invites WHERE member_id = ?", leavingId);
      house.leaveHouse(db, leavingId, now());
    });
    return state(c);
  });

  app.post("/api/chores", async (c) => {
    const input = await read(c, choreInput);
    needActive(input.rotation);
    db.tx(() => house.addChore(db, input, now()));
    return state(c);
  });
  app.put("/api/chores/:id", async (c) => {
    const input = await read(c, choreInput);
    unchanged(c, "chores");
    needActive(input.rotation);
    db.tx(() => found(house.updateChore(db, param(c), input, now())));
    return state(c);
  });
  app.delete("/api/chores/:id", (c) => {
    unchanged(c, "chores");
    found(db.run("DELETE FROM chores WHERE id = ?", param(c)).changes);
    return state(c);
  });
  app.put("/api/chores/:id/turns/:due", async (c) => {
    const input = await read(c, turnInput);
    unchanged(c, "chores");
    const chore = house.getChores(db, now()).find((x) => x.id === param(c));
    found(chore);
    const due = c.req.param("due");
    const turn = [...chore!.weeks.flat(), ...chore!.later].find((t) => t.due === due);
    if (!turn) throw fail(409, "That turn has passed.");
    if ("done" in input) {
      if (!turn.open) throw fail(409, "That turn hasn't started yet.");
      if (input.done !== turn.done) db.tx(() => {
        if (input.done) db.run("INSERT INTO completions VALUES (?, ?)", chore!.id, due);
        else db.run("DELETE FROM completions WHERE chore_id = ? AND due = ?", chore!.id, due);
        notify(db, c.get("me"), clock(), "completions", input.done ? "A housemate completed a chore." : "A housemate reopened a chore.");
      });
    } else {
      if (turn.done) throw fail(409, "That turn is already done.");
      needActive([input.memberId]);
      if (turn.memberId === input.memberId) return state(c);
      const giveBack = input.swap ? turnInReturn(chore!, turn, input.memberId) : undefined;
      if (input.swap && !giveBack) throw fail(409, "They have no later turn to swap.");
      if (giveBack) needActive([turn.memberId]);
      db.tx(() => {
        db.run("INSERT OR REPLACE INTO handovers VALUES (?, ?, ?)", chore!.id, due, input.memberId);
        if (giveBack) db.run("INSERT OR REPLACE INTO handovers VALUES (?, ?, ?)", chore!.id, giveBack.due, turn.memberId);
        notify(db, c.get("me"), clock(), "handovers", giveBack ? "A housemate swapped a chore turn with you." : "A chore turn involving you was reassigned.", new Set([turn.memberId, input.memberId]));
      });
    }
    return state(c);
  });

  const readShares = (split: Split, amount: number, payerId: number) => {
    if ("percentages" in split && split.percentages.reduce((t, s) => t + s.amount, 0) !== ALL) throw fail(400, "The percentages don't add up to 100%.");
    const shares = shareOut(split, amount, payerId);
    if (new Set(shares.map((s) => s.memberId)).size !== shares.length) throw fail(400, "Each housemate can be listed once.");
    if (shares.reduce((t, s) => t + s.amount, 0) !== amount) throw fail(400, "The shares don't add up to the total.");
    return shares;
  };
  const writeExpense = (c: Context<Env>, input: z.output<typeof expenseInput>, expenseId?: number) => {
    const { split, receipt, members, currency, ...e } = input;
    checkCurrency(currency, house.houseRow(db)!.currency);
    sameMembers(members);
    const shares = readShares(split, e.amount, e.payerId);
    const before = expenseId === undefined ? null : capture(db, expenseId);
    if (before?.isPayment) throw fail(409, "A payment can't be changed into an expense.");
    const involved = new Set(before ? [before.payerId, ...before.shares.map((s) => s.memberId)] : []);
    needActive([e.payerId, ...shares.map((s) => s.memberId)].filter((m) => !involved.has(m)));
    const saved = house.saveExpense(db, { ...e, shares }, expenseId);
    saveReceipt(db, saved, receipt);
    record(db, c.get("me"), clock(), before, capture(db, saved));
  };
  app.get("/api/expenses", (c) => {
    const cursor = z.object({ beforeDate: date, beforeId: z.coerce.number().int().positive(), version: z.coerce.number().int() }).safeParse(c.req.query());
    if (!cursor.success) throw fail(400, "Choose where to continue in Spending.");
    const { beforeDate, beforeId, version } = cursor.data;
    if (version !== house.houseRow(db)!.version) throw fail(409, "The house has changed. Open older spending again.");
    return c.json(house.spending(db, { date: beforeDate, id: beforeId }));
  });
  app.post("/api/expenses", async (c) => {
    const input = await read(c, expenseInput);
    return once(c, input, () => writeExpense(c, input));
  });
  app.put("/api/expenses/:id", async (c) => {
    const input = await read(c, expenseInput);
    db.tx(() => {
      unchanged(c, "expenses");
      writeExpense(c, input, param(c));
    });
    return state(c);
  });
  app.put("/api/expenses/:id/note", async (c) => {
    const { note } = await read(c, expenseNoteInput);
    db.tx(() => {
      unchanged(c, "expenses");
      const id = param(c);
      const before = capture(db, id);
      if (before.note === note) return;
      db.run("UPDATE expenses SET note = ? WHERE id = ?", note, id);
      record(db, c.get("me"), clock(), before, capture(db, id));
    });
    return state(c);
  });
  app.get("/api/history", (c) => {
    const before = c.req.query("beforeId");
    if (before !== undefined && !Number.isSafeInteger(Number(before))) throw fail(400, "Invalid history position.");
    return c.json(history(db, before === undefined ? undefined : Number(before)));
  });
  app.post("/api/history/:id/undo", (c) => {
    db.tx(() => {
      if (!undo(db, param(c), c.get("me"), clock())) throw fail(409, "That change can't be undone now. Check the latest history.");
    });
    return state(c);
  });
  app.on("GET", ["/api/expenses/:id/receipt", "/api/history/:id/receipt"], (c) => {
    const row = db.get<{ jpeg: Uint8Array<ArrayBuffer> }>(c.req.path.startsWith("/api/history/")
      ? "SELECT jpeg FROM history_receipts WHERE id = ?"
      : "SELECT jpeg FROM history_receipts JOIN receipts ON receipt_id = id WHERE expense_id = ?", param(c));
    found(row);
    return c.body(row!.jpeg, 200, { "content-type": "image/jpeg", "x-content-type-options": "nosniff" });
  });
  app.delete("/api/expenses/:id", (c) => {
    db.tx(() => {
      unchanged(c, "expenses");
      const before = capture(db, param(c));
      db.run("DELETE FROM expenses WHERE id = ?", param(c));
      record(db, c.get("me"), clock(), before, null);
    });
    return state(c);
  });
  const suggestion = (balances: Map<number, number>, from: number, to: number) =>
    settle(balances).find((t) => t.from === from && t.to === to);
  app.get("/api/payment-items", (c) => {
    const from = Number(c.req.query("from")), to = Number(c.req.query("to"));
    const transfer = suggestion(house.balances(db), from, to);
    if (!transfer || transfer.amount !== Number(c.req.query("amount"))) throw fail(409, "The balance changed. Reopen the payment.");
    return c.json(house.paymentItems(db, from, to, transfer.amount));
  });
  const pay = (c: Context<Env>, p: z.output<typeof paymentInput>) => {
    if (p.currency) checkCurrency(p.currency, house.houseRow(db)!.currency, "payment");
    if (p.from === p.to) throw fail(400, "Pick two different housemates.");
    needKnown([p.from, p.to]);
    // Someone who has left can only settle what's still open, not end up owing or owed something new.
    const active = new Set(house.activeIds(db));
    const balances = house.balances(db);
    if (!active.has(p.from) && p.amount > -balances.get(p.from)!) throw fail(409, "The person paying has left, and doesn't owe that much.");
    if (!active.has(p.to) && p.amount > balances.get(p.to)!) throw fail(409, "The person being paid has left, and isn't owed that much.");
    // Both people see the same debt and may both record it. Whether it still matches the suggested
    // payments doesn't matter: the money may already have been sent.
    const { from, to, amount } = p;
    if (paymentConflict(db, from, to, amount, p)) throw fail(409, "Someone just recorded that same payment. If this is another one, start again.");
    let note = p.note;
    if (p.items) {
      const transfer = suggestion(balances, from, to);
      const open = new Map(transfer && house.paymentItems(db, from, to, transfer.amount).map((item) => [item.id, item]));
      const names: string[] = [];
      let sum = 0;
      for (const item of p.items) {
        const match = open.get(item.id);
        if (!match || match.revision !== item.revision || match.amount !== item.amount) {
          throw fail(409, "These expenses changed. Reopen the payment and check the items.");
        }
        open.delete(item.id);
        sum += match.amount;
        names.push(match.description);
      }
      if (sum !== amount) throw fail(400, "The selected items don't add up to the payment.");
      if (!note) note = names.join(", ").slice(0, 500);
    }
    const saved = house.saveExpense(db, {
      description: "Payment", note, payerId: from, date: now(), isPayment: true, amount,
      shares: [{ memberId: to, amount }],
    });
    for (const item of p.items ?? []) {
      db.run("INSERT INTO payment_items (payment_id, expense_id, amount) VALUES (?, ?, ?)", saved, item.id, item.amount);
    }
    record(db, c.get("me"), clock(), null, capture(db, saved));
  };
  app.post("/api/payments", async (c) => {
    const p = await read(c, paymentInput);
    return once(c, p, () => pay(c, p));
  });

  const checkBill = (b: z.output<typeof billInput>) => {
    sameMembers(b.members);
    needActive([b.payerId, ...readShares(b.split, b.amount, b.payerId).map((s) => s.memberId)]);
  };
  app.post("/api/bills", async (c) => {
    const b = await read(c, billInput);
    return once(c, b, () => {
      checkBill(b);
      const { id: billId } = db.run("INSERT INTO bills (description, note, amount, payer_id, day, next_on) VALUES (?, ?, ?, ?, ?, ?)", b.description, b.note ?? "", b.amount, b.payerId, b.day, firstMonthly(now(), b.day));
      house.setBillSplit(db, billId, b.split);
    });
  });
  app.put("/api/bills/:id", async (c) => {
    const b = await read(c, billInput);
    unchanged(c, "bills");
    checkBill(b);
    house.postBills(db, now(), clock());
    db.tx(() => {
      const old = db.get<{ day: number; next_on: string }>("SELECT day, next_on FROM bills WHERE id = ?", param(c));
      found(old);
      // Move within the month already scheduled, so a month is never charged twice.
      const nextOn = old!.day === b.day ? old!.next_on : firstMonthly(`${old!.next_on.slice(0, 7)}-01`, b.day);
      db.run("UPDATE bills SET description = ?, note = COALESCE(?, note), amount = ?, payer_id = ?, day = ?, next_on = ? WHERE id = ?", b.description, b.note ?? null, b.amount, b.payerId, b.day, nextOn, param(c));
      house.setBillSplit(db, param(c), b.split);
    });
    return state(c);
  });
  app.delete("/api/bills/:id", (c) => {
    unchanged(c, "bills");
    house.postBills(db, now(), clock());
    found(db.run("DELETE FROM bills WHERE id = ?", param(c)).changes);
    return state(c);
  });

  app.post("/api/supplies", async (c) => {
    const s = await read(c, supplyInput);
    db.run("INSERT INTO supplies (name, lasts_days, stocked_on) VALUES (?, ?, ?)", s.name, s.lastsDays, now());
    return state(c);
  });
  app.put("/api/supplies/:id", async (c) => {
    const s = await read(c, supplyInput);
    unchanged(c, "supplies");
    found(db.run("UPDATE supplies SET name = ?, lasts_days = ? WHERE id = ?", s.name, s.lastsDays, param(c)).changes);
    return state(c);
  });
  app.delete("/api/supplies/:id", (c) => {
    unchanged(c, "supplies");
    found(db.run("DELETE FROM supplies WHERE id = ?", param(c)).changes);
    return state(c);
  });
  app.post("/api/supplies/:id/out", (c) => {
    unchanged(c, "supplies");
    const s = db.get<{ lasts_days: number; stocked_on: string; is_out: number }>("SELECT * FROM supplies WHERE id = ?", param(c));
    found(s);
    if (!s!.is_out) {
      // Learn from what really happened: meet the old estimate halfway.
      const lasted = Math.max(1, daysBetween(s!.stocked_on, now()));
      db.tx(() => {
        db.run("UPDATE supplies SET is_out = 1, lasts_days = ? WHERE id = ?", Math.min(MAX_DAYS, Math.max(1, Math.round((s!.lasts_days + lasted) / 2))), param(c));
        notify(db, c.get("me"), clock(), "supplies", "A housemate marked a supply as out.");
      });
    }
    return state(c);
  });
  app.post("/api/supplies/:id/bought", async (c) => {
    const input = await read(c, boughtInput);
    const me = c.get("me");
    return once(c, input, () => {
      unchanged(c, "supplies");
      const { amount: cost, members } = input;
      if (cost) sameMembers(members);
      const s = db.get<{ name: string }>("SELECT name FROM supplies WHERE id = ?", param(c));
      found(s);
      db.run("UPDATE supplies SET stocked_on = ?, is_out = 0 WHERE id = ?", now(), param(c));
      notify(db, me, clock(), "supplies", "A housemate restocked a supply.");
      if (cost) {
        const saved = house.saveExpense(db, { description: s!.name, amount: cost, payerId: me, date: now(), shares: splitEqually(cost, house.activeIds(db), me) });
        record(db, me, clock(), null, capture(db, saved));
      }
    });
  });

  app.post("/api/notes", async (c) => {
    const n = await read(c, noteInput);
    db.tx(() => {
      db.run("INSERT INTO notes (title, body, edited_by, edited_on) VALUES (?, ?, ?, ?)", n.title, n.body, c.get("me"), now());
      notify(db, c.get("me"), clock(), "notes", "A housemate added a note.");
    });
    return state(c);
  });
  /** Why a change to a note didn't apply: it's gone, or someone else changed it first. */
  const noteChanged = (noteId: number) => {
    const editor = db.get<{ name: string }>("SELECT m.name FROM notes n JOIN members m ON m.id = n.edited_by WHERE n.id = ?", noteId);
    found(editor);
    return fail(409, `${editor!.name} changed this note while you had it open. Copy anything you want to keep, then close it and open the new version.`);
  };
  app.put("/api/notes/:id", async (c) => {
    const n = await read(c, noteInput.extend({ revision: z.int() }));
    db.tx(() => {
      const { changes } = db.run("UPDATE notes SET title = ?, body = ?, edited_by = ?, edited_on = ?, revision = revision + 1 WHERE id = ? AND revision = ?",
        n.title, n.body, c.get("me"), now(), param(c), n.revision);
      if (!changes) throw noteChanged(param(c));
      notify(db, c.get("me"), clock(), "notes", "A housemate edited a note.");
    });
    return state(c);
  });
  app.delete("/api/notes/:id/:revision", (c) => {
    db.tx(() => {
      if (!db.run("DELETE FROM notes WHERE id = ? AND revision = ?", param(c), param(c, "revision")).changes) throw noteChanged(param(c));
      notify(db, c.get("me"), clock(), "notes", "A housemate deleted a note.");
    });
    return state(c);
  });

  app.all("/api/*", () => { throw fail(404, "There's nothing at that address."); });
  return app;
}
