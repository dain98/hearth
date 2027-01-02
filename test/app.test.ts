import assert from "node:assert/strict";
import { createECDH, verify, createPublicKey, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { House, PaymentItem, Session } from "../src/shared/types.ts";
import type { HistoryPage } from "../src/shared/history.ts";
import { createApp } from "../src/server/app.ts";
import { listModels, pickModels } from "../src/server/vision.ts";
import { Db, migrations } from "../src/server/db.ts";
import { snapshot } from "../src/server/house.ts";
import { encrypt } from "../src/server/push.ts";
import { reminderFor, sendReminders } from "../src/server/reminders.ts";

type Reply<Path extends string> = (Path extends "/session" ? Session
  : Path extends "/push" ? { key: string; endpoint: string | null }
  : Path extends "/invites" | `/members/${number}/reset` ? { path: string }
  : Path extends `/history${string}` ? HistoryPage
  : Path extends `/payment-items${string}` ? PaymentItem[]
  : House) & { error: string };

// 2026-12-28 is a Monday.
function start(setupCode?: string, post?: typeof fetch) {
  const db = new Db(":memory:");
  const clock = { now: new Date("2026-12-28T12:00:00Z") };
  const app = createApp(db, { ntfy: { url: "http://127.0.0.1:1" }, setupCode, clock: () => clock.now, post });
  const client = () => {
    let cookie = "";
    const revisions = new Map<string, number>();
    return async <P extends string>(method: string, path: P, body?: unknown, extra: Record<string, string> = {}) => {
      const revision = revisions.get(path.split("/").slice(0, 3).join("/"));
      const headers = { "content-type": "application/json", cookie, "idempotency-key": randomUUID(), ...(revision && { "if-match": `"${revision}"` }), ...extra };
      const res = await app.request(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
      const data = res.status === 304 ? null : await res.json();
      if (data && typeof data === "object" && "me" in data) for (const table of ["chores", "supplies", "bills", "expenses"] as const) {
        for (const row of (data as House)[table]) revisions.set(`/${table}/${row.id}`, row.revision);
      }
      return { status: res.status, data: data as Reply<P> };
    };
  };
  return { db, app, clock, client, on: (date: string) => { clock.now = new Date(`${date}T12:00:00Z`); } };
}

async function household(post?: typeof fetch) {
  const h = start(undefined, post);
  const priya = h.client(), theo = h.client();
  assert.equal((await priya("POST", "/setup", { houseName: "Alder", currency: "GBP", timezone: "UTC", name: "Priya", color: "#edbd45", password: "password1" })).status, 200);
  const join = async (as: typeof theo, name: string, color: string) => {
    const { path } = (await priya("POST", "/invites")).data;
    return as("POST", path.replace("/join", "/invites"), { name, color, password: "password2" });
  };
  assert.equal((await join(theo, "Theo", "#f3776f")).status, 200);
  const house = async (as = priya): Promise<House> => (await as("GET", "/house")).data;
  return { ...h, priya, theo, join, house };
}
const who = (h: House, chore = 0) => h.chores[chore]!.weeks.map((w) => w.map((t) => t.memberId).join("+"));
const chore = (over = {}) => ({ name: "Bins", schedule: { kind: "week", every: 1, days: [2] }, turnBy: "time", rotation: [1, 2], ...over });

test("notifications are encrypted as in RFC 8291's example", () => {
  const keys = createECDH("prime256v1");
  keys.setPrivateKey(Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"));
  const browser = { endpoint: "", p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };
  assert.equal(
    encrypt("When I grow up, I want to be a watermelon", browser, keys, Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url")).toString("base64url"),
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  );
});

test("reminders go once to each signed-in device, and stop when it signs out", async () => {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  let answer = (_url: string) => 201;
  const post = (async (url: string, init: { headers: Record<string, string> }) => {
    sent.push({ url, headers: init.headers });
    return new Response(null, { status: answer(url) });
  }) as unknown as typeof fetch;
  const { db, client, priya, clock } = await household(post);
  const phone = client();
  await phone("POST", "/login", { name: "Priya", password: "password1" });
  const at = (name: string) => ({ endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" } });
  for (const endpoint of ["http://web.push.apple.com/x", "https://127.0.0.1/x", "https://web.push.apple.com.evil.test/x", "https://evilpush.apple.com/x", "https://web.push.apple.com:8443/x"]) {
    assert.equal((await phone("PUT", "/push", { ...at(""), endpoint })).status, 400, endpoint);
  }
  assert.equal((await phone("POST", "/push/test", {})).status, 400, "it isn't on yet");
  const { key } = (await phone("GET", "/push")).data;
  assert.equal((await phone("GET", "/push")).data.key, key, "the house keeps its key");
  assert.equal((await phone("PUT", "/push", at("phone"))).status, 200);
  assert.equal((await phone("GET", "/push")).data.endpoint, "https://web.push.apple.com/phone");
  assert.equal((await priya("GET", "/push")).data.endpoint, null, "each sign-in turns on its own");
  assert.equal((await priya("PUT", "/push", at("laptop"))).status, 200);
  assert.equal((await phone("POST", "/push/test", {})).status, 200);
  assert.deepEqual(sent.map((s) => s.url), ["https://web.push.apple.com/phone"]);

  const [, token, k] = /^vapid t=(.+), k=(.+)$/.exec(sent[0]!.headers.authorization!)!;
  assert.equal(k, key);
  const [header, claims, signature] = token!.split(".");
  assert.equal(JSON.parse(Buffer.from(claims!, "base64url").toString()).aud, "https://web.push.apple.com");
  const point = Buffer.from(key, "base64url");
  const jwk = { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") };
  assert.ok(verify("sha256", Buffer.from(`${header}.${claims}`), { key: createPublicKey({ format: "jwk", key: jwk }), dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url")));

  await priya("POST", "/chores", chore({ schedule: { kind: "week", every: 1, days: [0, 1, 2, 3, 4, 5, 6] }, rotation: [1] }));
  const evening = async (time: string) => { sent.length = 0; clock.now = new Date(`${time}:00Z`); await sendReminders(db, { url: "http://127.0.0.1:1" }, clock.now, post); return sent.map((s) => s.url.split("/").pop()).sort(); };
  answer = () => 500;
  assert.deepEqual(await evening("2026-12-28T18:00"), ["laptop", "phone"]);
  answer = (url) => (url.endsWith("laptop") ? 410 : 201);
  assert.deepEqual(await evening("2026-12-28T18:01"), ["laptop", "phone"], "nothing arrived, so it tries again");
  assert.deepEqual(await evening("2026-12-28T18:02"), [], "one arrived, so it doesn't repeat it");
  answer = () => 201;
  assert.deepEqual(await evening("2026-12-29T18:00"), ["phone"], "a browser that's gone is forgotten");
  await phone("POST", "/logout", {});
  assert.deepEqual(await evening("2026-12-30T18:00"), []);
});

test("personal reminder choices are independent, private, and don't reset with profile edits", async () => {
  const { db, priya, theo, house } = await household();
  await priya("POST", "/chores", chore());
  await priya("POST", "/supplies", { name: "Milk", lastsDays: 3 });
  const today = () => reminderFor(db, 1, "2026-12-30");
  const tomorrow = () => reminderFor(db, 1, "2026-12-31");
  assert.equal(today(), "Due today: Bins");
  assert.equal(tomorrow(), "Still to do: Bins\nRunning low: Milk");
  const before = await house();
  for (const invalid of [{ unknown: true }, { dueToday: "false" }, { notes: 1 }]) {
    assert.equal((await priya("PUT", "/me/notifications", invalid)).status, 400);
  }
  await priya("PUT", "/me/notifications", { dueToday: false, notes: true });
  await priya("PUT", "/me/notifications", { overdue: false });
  await priya("PUT", "/me", { name: "Pri" });
  assert.equal(today(), "");
  assert.equal(tomorrow(), "Running low: Milk");
  await priya("PUT", "/me/notifications", { lowSupplies: false });
  assert.equal(tomorrow(), "");
  assert.equal((await house()).me.notifications!.notes, true);
  assert.equal((await house(theo)).me.notifications!.notes, false);
  assert.ok((await house(theo)).members.every((m) => !("notifications" in m)));
  assert.equal((await priya("GET", "/house", undefined, { "if-none-match": `"1:${before.version}:${before.today}"` })).status, 200);
});

test("spending alerts follow participants through split changes, payments, deletions, undo and automatic bills", async () => {
  const { priya, theo, join, client, house, on } = await household();
  const sam = client();
  await join(sam, "Sam", "#7dbbf2");
  const opts = { payments: true, changes: true, bills: true, expenses: true };
  for (const as of [priya, sam, theo]) await as("PUT", "/me/notifications", opts);
  const kinds = async (as: typeof priya) => (await house(as)).me.alerts!.map((a) => a.kind);
  const expense = { description: "Private shopping", amount: 2000, payerId: 1, date: "2026-12-28", split: { equally: [1, 2] } };
  const key = { "idempotency-key": randomUUID() };
  await priya("POST", "/expenses", expense, key);
  await priya("POST", "/expenses", expense, key);
  assert.deepEqual(await kinds(theo), ["expenses"]);
  assert.deepEqual(await kinds(priya), []);
  assert.deepEqual(await kinds(sam), []);
  await priya("PUT", "/expenses/1", { ...expense, split: { equally: [1, 3] } });
  assert.deepEqual(await kinds(theo), ["expenses", "changes"]);
  await priya("PUT", "/expenses/1/note", { note: "Secret" });
  await priya("DELETE", "/expenses/1");
  const deletion = (await priya("GET", "/history")).data.events[0]!;
  await priya("POST", `/history/${deletion.id}/undo`);
  assert.deepEqual(await kinds(sam), ["changes", "changes", "changes", "changes"]);
  await sam("POST", "/payments", { from: 3, to: 1, amount: 1000, after: (await house(sam)).ledger });
  assert.deepEqual(await kinds(priya), ["payments"]);
  assert.deepEqual(await kinds(theo), ["expenses", "changes"]);
  await priya("POST", "/bills", { description: "Rent", amount: 2000, payerId: 1, day: 1, split: { equally: [1, 2] } });
  on("2027-01-01");
  assert.deepEqual(await kinds(theo), ["bills"]);
  assert.deepEqual(await kinds(priya), ["bills"]);
  assert.deepEqual(await kinds(sam), []);
});

test("activity alerts ignore own actions, failed writes and unchanged chores or supplies", async () => {
  const { priya, theo, house } = await household();
  const note = { title: "Secret", body: "Private" };
  await priya("POST", "/notes", note);
  await theo("PUT", "/me/notifications", { handovers: true, completions: true, supplies: true, notes: true });
  await theo("POST", "/notes", note);
  assert.deepEqual((await house(theo)).me.alerts, []);
  await priya("POST", "/chores", chore());
  const turn = "/chores/1/turns/2026-12-30";
  await priya("PUT", turn, { memberId: 2, swap: true });
  for (const done of [true, true, false]) await priya("PUT", turn, { done });
  await priya("POST", "/supplies", { name: "Milk", lastsDays: 7 });
  await priya("POST", "/supplies/1/out");
  await priya("POST", "/supplies/1/out");
  await priya("POST", "/supplies/1/bought", { amount: null });
  await priya("POST", "/notes", note);
  await priya("PUT", "/notes/3", { ...note, body: "updated", revision: 1 });
  assert.equal((await priya("PUT", "/notes/3", { ...note, revision: 1 })).status, 409);
  await priya("DELETE", "/notes/3/2");
  const alerts = (await house(theo)).me.alerts!;
  assert.deepEqual(alerts.map((a) => a.kind), ["handovers", "completions", "completions", "supplies", "supplies", "notes", "notes", "notes"]);
  assert.doesNotMatch(JSON.stringify(alerts), /Secret|Private|Priya|Milk|updated/);
});

test("activity before the reminder hour retries only failed destinations and respects mute and logout", async () => {
  const { priya, theo, db, client } = await household();
  const phone = client();
  await phone("POST", "/login", { name: "Theo", password: "password2" });
  const keys = createECDH("prime256v1");
  const p256dh = keys.generateKeys().toString("base64url");
  for (const [as, name] of [[phone, "phone"], [theo, "laptop"]] as const) {
    await as("PUT", "/push", { endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh, auth: "BTBZMqHH6r4Tts7J_aSIgg" } });
  }
  let failed = true;
  const tick = async (minute: number) => {
    const sent: string[] = [];
    await sendReminders(db, { url: "" }, new Date(Date.UTC(2026, 11, 28, 12, minute)), async (url) => {
      const name = String(url).split("/").pop()!;
      sent.push(name);
      return new Response(null, { status: failed && name === "phone" ? 503 : 201 });
    });
    return sent.sort();
  };
  const add = () => priya("POST", "/notes", { title: "Hello", body: "" });
  await add();
  await theo("PUT", "/me/notifications", { notes: true });
  assert.deepEqual(await tick(0), []);
  await add();
  await add();
  assert.deepEqual(await tick(1), ["laptop", "phone"]);
  failed = false;
  assert.deepEqual(await tick(2), ["phone"]);
  assert.deepEqual(await tick(3), []);
  await add();
  await theo("PUT", "/me/notifications", { notes: false });
  await theo("PUT", "/me/notifications", { notes: true });
  assert.deepEqual(await tick(4), []);
  await add();
  await phone("POST", "/logout");
  assert.deepEqual(await tick(5), ["laptop"]);
});

test("the API is closed without a session, and setup runs once", async () => {
  const { client, app } = await household();
  const stranger = client();
  assert.equal((await stranger("GET", "/house")).status, 401);
  assert.equal((await stranger("DELETE", "/chores/1")).status, 401);
  assert.equal((await stranger("POST", "/setup", { houseName: "X", currency: "GBP", timezone: "UTC", name: "X", color: "#7dbbf2", password: "password3" })).status, 409);
  assert.equal((await app.request("/api/login", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" })).status, 415);
});

test("signing in over HTTP and HTTPS uses separate cookies, so neither blocks the other", async () => {
  const { app } = await household();
  const login = async (proto: string) => {
    const res = await app.request("/api/login", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-proto": proto }, body: JSON.stringify({ name: "Priya", password: "password1" }) });
    assert.equal(res.status, 200);
    return res.headers.get("set-cookie")!;
  };
  const http = await login("http"), https = await login("https");
  assert.notEqual(http.split("=")[0], https.split("=")[0]);
  assert.doesNotMatch(http, /Secure/);
  assert.match(https, /^__Host-.*Path=\/.*Secure/);
  const cookie = `${https.split(";")[0]}; ${http.split(";")[0]}`;
  const signedIn = async (proto: string) => ((await (await app.request("/api/session", { headers: { cookie, "x-forwarded-proto": proto } })).json()) as Session).signedIn;
  assert.equal((await app.request("/api/logout", { method: "POST", headers: { "content-type": "application/json", cookie, "x-forwarded-proto": "http" }, body: "{}" })).status, 200);
  assert.deepEqual([await signedIn("http"), await signedIn("https")], [false, true]);
});

test("with a setup code, only someone who has it can claim the house, and guessing is cut off", async () => {
  const setup = { houseName: "Alder", currency: "GBP", timezone: "UTC", name: "Priya", color: "#edbd45", password: "password1" };
  const claim = (h: ReturnType<typeof start>, code?: string) => h.client()("POST", "/setup", { ...setup, code }).then((r) => r.status);
  const h = start("open-sesame");
  assert.equal((await h.client()("GET", "/session")).data.needsCode, true);
  assert.equal(await claim(h), 403);
  assert.equal(await claim(h, "guess"), 403);
  assert.equal(await claim(h, " open-sesame "), 200);
  assert.deepEqual([await claim(h, "guess"), await claim(h, "open-sesame")], [409, 409]);
  const other = start("open-sesame");
  for (let i = 0; i < 10; i++) assert.equal(await claim(other, `guess${i}`), 403);
  assert.equal(await claim(other, "open-sesame"), 429);
});

test("turns rotate weekly and wrap", async () => {
  const { priya, on, house } = await household();
  await priya("POST", "/chores", chore());
  assert.deepEqual(who(await house()), ["1", "2", "1", "2"]);
  await priya("PUT", "/chores/1/turns/2026-12-30", { done: true });
  on("2027-01-04");
  assert.deepEqual(who(await house()), ["2", "1", "2", "1"]);
});

test("a chore whose day has passed starts next week", async () => {
  const { priya, on, house } = await household();
  on("2026-12-31");
  await priya("POST", "/chores", chore());
  const h = await house();
  assert.deepEqual(who(h), ["", "1", "2", "1"]);
  assert.equal(h.chores[0]!.next.due, "2027-01-06");
});

test("an unfinished turn stays with its person until the next one is due", async () => {
  const { priya, on, house } = await household();
  await priya("POST", "/chores", chore());
  on("2027-01-05");
  let h = await house();
  assert.deepEqual(who(h), ["1+2", "1", "2", "1"]);
  assert.deepEqual(h.chores[0]!.weeks[0]!.map((t) => t.late), [true, false]);
  on("2027-01-06");
  h = await house();
  assert.deepEqual(who(h), ["2", "1", "2", "1"]);
});

test("daily turns pass on each day or each week, and a skipped day is missed once the next comes", async () => {
  const { priya, on, house } = await household();
  const daily = { kind: "week", every: 1, days: [0, 1, 2, 3, 4, 5, 6] };
  await priya("POST", "/chores", chore({ schedule: daily }));
  await priya("POST", "/chores", chore({ name: "Dishes", schedule: daily, turnBy: "period" }));
  let h = await house();
  assert.deepEqual(who(h).slice(0, 2), ["1+2+1+2+1+2+1", "2+1+2+1+2+1+2"]);
  assert.deepEqual(who(h, 1).slice(0, 2), ["1+1+1+1+1+1+1", "2+2+2+2+2+2+2"]);
  on("2026-12-30");
  h = await house();
  assert.deepEqual(h.chores[0]!.weeks[0]!.slice(0, 3).map((t) => [t.missed, t.late]), [[true, false], [true, false], [false, false]]);
});

test("a monthly chore can be done early, and unticked again", async () => {
  const { priya, house } = await household();
  await priya("POST", "/chores", chore({ schedule: { kind: "nth", every: 1, nth: 1, weekday: 5 } }));
  assert.deepEqual(who(await house()), ["1", "", "", ""]);
  await priya("PUT", "/chores/1/turns/2027-01-02", { done: true });
  assert.equal((await house()).chores[0]!.next.due, "2027-02-06");
  await priya("PUT", "/chores/1/turns/2027-02-06", { done: true });
  assert.equal((await house()).chores[0]!.next.due, "2027-03-06");
  await priya("PUT", "/chores/1/turns/2027-01-02", { done: false });
  assert.equal((await house()).chores[0]!.next.due, "2027-01-02");
});

test("giving away a turn changes only that turn; future turns can't be finished", async () => {
  const { priya, house } = await household();
  await priya("POST", "/chores", chore());
  await priya("PUT", "/chores/1/turns/2026-12-30", { memberId: 2 });
  assert.deepEqual(who(await house()), ["2", "2", "1", "2"]);
  assert.equal((await priya("PUT", "/chores/1/turns/2027-01-06", { done: true })).status, 409);
});

test("swapping gives back the other person's next turn, and swapping again undoes it", async () => {
  const { priya, client, join, house } = await household();
  await join(client(), "Sam", "#7dbbf2");
  await priya("POST", "/chores", chore({ rotation: [1, 2, 3] }));
  assert.deepEqual(who(await house()), ["1", "2", "3", "1"]);
  await priya("PUT", "/chores/1/turns/2026-12-30", { memberId: 3, swap: true });
  assert.deepEqual(who(await house()), ["3", "2", "1", "1"]);
  await priya("PUT", "/chores/1/turns/2026-12-30", { memberId: 1, swap: true });
  assert.deepEqual(who(await house()), ["1", "2", "3", "1"]);
});

test("a swap reaches past the four weeks on show, and needs someone who shares the chore", async () => {
  const { priya, client, join, on, house } = await household();
  await join(client(), "Sam", "#7dbbf2");
  await priya("POST", "/chores", chore({ schedule: { kind: "day", every: 1, day: 1 } }));
  await priya("PUT", "/chores/1/turns/2027-01-01", { memberId: 2, swap: true });
  assert.equal((await priya("PUT", "/chores/1/turns/2027-01-01", { memberId: 3, swap: true })).status, 409);
  on("2027-02-01");
  const h = await house();
  assert.deepEqual([h.chores[0]!.next.due, h.chores[0]!.next.memberId], ["2027-02-01", 1]);
});

test("renaming a chore leaves finished turns alone; a new day restarts from today", async () => {
  const { priya, on, house } = await household();
  await priya("POST", "/chores", chore());
  await priya("PUT", "/chores/1/turns/2026-12-30", { done: true });
  on("2027-01-01");
  const { rotation } = (await house()).chores[0]!;
  await priya("PUT", "/chores/1", chore({ name: "Rubbish", rotation }));
  let c = (await house()).chores[0]!;
  assert.deepEqual([c.name, c.weeks[0]![0]!.done, c.next.memberId], ["Rubbish", true, 2]);
  await priya("PUT", "/chores/1", chore({ rotation: c.rotation, schedule: { kind: "week", every: 1, days: [6] } }));
  c = (await house()).chores[0]!;
  assert.deepEqual([c.next.due, c.next.memberId], ["2027-01-03", 2]);
});

test("editing a chore mid-rotation keeps whose turn it is", async () => {
  const { priya, on, house } = await household();
  await priya("POST", "/chores", chore());
  await priya("PUT", "/chores/1/turns/2026-12-30", { done: true });
  on("2027-01-04");
  const c = (await house()).chores[0]!;
  assert.deepEqual(c.rotation, [2, 1]);
  await priya("PUT", "/chores/1", { ...chore(), name: "Bins and recycling", rotation: c.rotation });
  assert.deepEqual(who(await house()), ["2", "1", "2", "1"]);
});

test("new housemates join shared rotations; leaving passes their turns on", async () => {
  const { priya, client, join, house, on } = await household();
  await priya("POST", "/chores", chore());
  await priya("POST", "/chores", chore({ name: "Theo's plants", rotation: [2] }));
  await join(client(), "Sam", "#7dbbf2");
  assert.deepEqual(who(await house()), ["1", "2", "3", "1"]);
  assert.deepEqual(who(await house(), 1), ["2", "2", "2", "2"]);
  await priya("PUT", "/chores/1/turns/2026-12-30", { done: true });
  await priya("PUT", "/chores/2/turns/2026-12-30", { done: true });
  on("2027-01-04");
  assert.equal((await priya("DELETE", "/members/2")).status, 200);
  const h = await house();
  assert.deepEqual(who(h), ["3", "1", "3", "1"]);
  assert.ok(h.chores[1]!.weeks.flat().every((t) => t.memberId !== 2));
});

test("nobody leaves owing money, and leaving ends their session", async () => {
  const { priya, theo, house } = await household();
  await priya("POST", "/expenses", { description: "Shop", amount: 1001, payerId: 1, date: "2026-12-28", split: { equally: [1, 2] } });
  assert.deepEqual((await house()).transfers, [{ from: 2, to: 1, amount: 500 }]);
  assert.equal((await priya("DELETE", "/members/2")).status, 409);
  await theo("POST", "/payments", { from: 2, to: 1, amount: 500, after: 1 });
  assert.deepEqual((await house()).transfers, []);
  assert.equal((await theo("DELETE", "/members/1")).status, 403);
  assert.equal((await priya("DELETE", "/members/2")).status, 200);
  assert.equal((await theo("GET", "/house")).status, 401);
});

test("exact shares must add up", async () => {
  const { priya } = await household();
  const e = (a: number, b: number) => priya("POST", "/expenses", { description: "Shop", amount: 1000, payerId: 1, date: "2026-12-28", split: { exactly: [{ memberId: 1, amount: a }, { memberId: 2, amount: b }] } });
  assert.equal((await e(300, 600)).status, 400);
  assert.equal((await e(300, 700)).status, 200);
});

test("bills catch up on missed months once each, and moving the day never double-charges", async () => {
  const { priya, on, house } = await household();
  const bill = { description: "Rent", amount: 90000, payerId: 1, day: 31, split: { equally: [1, 2] } };
  await priya("POST", "/bills", bill);
  on("2027-03-01");
  const dates = async () => (await house()).expenses.map((e) => e.date);
  assert.deepEqual(await dates(), ["2027-02-28", "2027-01-31", "2026-12-31"]);
  await priya("PUT", "/bills/1", { ...bill, day: 15 });
  assert.equal((await house()).bills[0]!.nextOn, "2027-03-15");
  assert.equal((await dates()).length, 3);
});

test("expenses and bills have their own notes, and a bill's isn't copied into spending", async () => {
  const { priya, on, house } = await household();
  const split = { equally: [1, 2] };
  const shop = { description: "Shop", amount: 1000, payerId: 1, date: "2026-12-28", split };
  const rent = { description: "Rent", amount: 90000, payerId: 1, day: 5, split };
  assert.equal((await priya("POST", "/expenses", { ...shop, note: "x".repeat(501) })).status, 400);
  await priya("POST", "/expenses", shop);
  await priya("POST", "/bills", { ...rent, note: " Reference: 14\nPaid by transfer " });
  let h = await house();
  assert.deepEqual([h.expenses[0]!.note, h.bills[0]!.note], ["", "Reference: 14\nPaid by transfer"]);

  await priya("PUT", "/expenses/1", { ...shop, note: "For the party" });
  on("2027-01-06");
  h = await house();
  assert.deepEqual(h.expenses.map((e) => [e.description, e.note]), [["Rent", ""], ["Shop", "For the party"]]);
  await priya("PUT", "/expenses/1", { ...shop, amount: 1200 });
  await priya("PUT", "/bills/1", { ...rent, amount: 95000 });
  h = await house();
  assert.deepEqual([h.expenses[1]!.note, h.bills[0]!.note], ["For the party", "Reference: 14\nPaid by transfer"]);
  await priya("PUT", "/expenses/1", { ...shop, note: "" });
  await priya("PUT", "/bills/1", { ...rent, note: "" });
  assert.equal((await house()).expenses[1]!.note, "");
  assert.equal((await house()).bills[0]!.note, "");
});

test("notes on spending can be added, edited and deleted from its history, then undone", async () => {
  const { priya, theo, house } = await household();
  assert.equal((await priya("POST", "/expenses", { description: "Shop", amount: 1000, payerId: 1, date: "2026-12-28", split: { equally: [1, 2] } })).status, 200);
  let events = (await priya("GET", "/history")).data.events;
  assert.equal(events[0]!.live, true);
  assert.equal(events[0]!.after!.note, "");
  assert.equal(events[0]!.canUndo, false);
  const addedRevision = events[0]!.after!.revision;

  assert.equal((await priya("PUT", "/expenses/1/note", { note: "x".repeat(501) })).status, 400);
  assert.equal((await priya("PUT", "/expenses/1/note", { note: " Snacks " })).status, 200);
  assert.equal((await house()).expenses.find((e) => e.id === 1)!.note, "Snacks");
  events = (await priya("GET", "/history")).data.events;
  assert.equal(events[0]!.after!.note, "Snacks");
  assert.equal(events[0]!.before!.note, "");
  assert.equal(events[0]!.live, true);
  assert.equal(events[0]!.canUndo, true);
  assert.equal(events[1]!.live, false, "the older change no longer holds the current note");
  assert.equal((await theo("PUT", "/expenses/1/note", { note: "Late" }, { "if-match": `"${addedRevision}"` })).status, 409);

  const same = events.length;
  assert.equal((await priya("PUT", "/expenses/1/note", { note: "Snacks" })).status, 200);
  assert.equal((await priya("GET", "/history")).data.events.length, same, "the same note isn't a change");

  assert.equal((await priya("PUT", "/expenses/1/note", { note: "Lunch snacks" })).status, 200);
  assert.equal((await priya("PUT", "/expenses/1/note", { note: "" })).status, 200);
  assert.equal((await house()).expenses.find((e) => e.id === 1)!.note, "");
  events = (await priya("GET", "/history")).data.events;
  assert.equal(events[0]!.before!.note, "Lunch snacks");
  assert.equal(events[0]!.after!.note, "");
  assert.equal((await priya("POST", `/history/${events[0]!.id}/undo`)).status, 200);
  assert.equal((await house()).expenses.find((e) => e.id === 1)!.note, "Lunch snacks");

  const { transfers, ledger } = await house();
  assert.equal((await priya("POST", "/payments", { ...transfers[0], after: ledger, note: "Rent" })).status, 200);
  const payment = (await house()).expenses.find((e) => e.isPayment)!;
  events = (await priya("GET", "/history")).data.events;
  assert.equal(events[0]!.live, true);
  assert.equal((await priya("PUT", `/expenses/${payment.id}/note`, { note: "January rent" })).status, 200);
  assert.equal((await house()).expenses.find((e) => e.id === payment.id)!.note, "January rent");
});

test("a bill keeps its exact shares every month, until they're changed or someone leaves", async () => {
  const { priya, on, house } = await household();
  const share = (one: number, two: number) => ({ exactly: [{ memberId: 1, amount: one }, { memberId: 2, amount: two }] });
  const bill = { description: "Rent", amount: 90000, payerId: 1, day: 5, split: share(55000, 35000) };
  assert.equal((await priya("POST", "/bills", { ...bill, split: share(55000, 34999) })).status, 400);
  assert.equal((await priya("POST", "/bills", bill)).status, 200);
  assert.deepEqual((await house()).bills[0]!.split, bill.split);
  on("2027-02-10");
  let h = await house();
  assert.deepEqual(h.expenses.map((e) => e.shares), [bill.split.exactly, bill.split.exactly]);
  assert.deepEqual(h.transfers, [{ from: 2, to: 1, amount: 70000 }]);

  assert.equal((await priya("PUT", "/bills/1", { ...bill, amount: 95000 })).status, 400);
  for (const e of h.expenses) await priya("DELETE", `/expenses/${e.id}`);
  const left = await priya("DELETE", "/members/2");
  assert.deepEqual([left.status, left.data.error], [409, "Theo has a set share of the Rent bill. Split it without them first, under Money."]);
  assert.equal((await priya("PUT", "/bills/1", { ...bill, split: share(90000, 0) })).status, 200);
  h = await house();
  assert.deepEqual(h.bills[0]!.split, { exactly: [{ memberId: 1, amount: 90000 }] });
  assert.equal(h.expenses.length, 0);
  await priya("PUT", "/bills/1", { ...bill, split: { equally: [1, 2] } });
  assert.deepEqual((await house()).bills[0]!.split, { equally: [1, 2] });
});

test("percentages follow the bill's amount, and pass on in proportion when someone leaves", async () => {
  const { priya, on, house, join, client } = await household();
  assert.equal((await join(client(), "Ada", "#64c08f")).status, 200);
  const pc = (...p: number[]) => ({ percentages: p.map((amount, i) => ({ memberId: i + 1, amount })) });
  const bill = { description: "Rent", amount: 100_000, payerId: 1, day: 5, split: pc(4000, 3000, 3000) };
  assert.equal((await priya("POST", "/bills", { ...bill, split: pc(4000, 3000, 2999) })).status, 400);
  assert.equal((await priya("POST", "/bills", bill)).status, 200);
  assert.equal((await priya("PUT", "/bills/1", { ...bill, amount: 100_001 })).status, 200);
  assert.equal((await priya("DELETE", "/members/3")).status, 200);
  assert.deepEqual((await house()).bills[0]!.split, pc(5714, 4286));
  on("2027-01-05");
  const { shares } = (await house()).expenses[0]!;
  assert.deepEqual(shares, [{ memberId: 1, amount: 57141 }, { memberId: 2, amount: 42860 }]);
});

test("removing the only person on a bill asks first, so the bill never vanishes", async () => {
  for (const split of [{ equally: [2] }, { exactly: [{ memberId: 2, amount: 5000 }] }, { percentages: [{ memberId: 2, amount: 10000 }] }]) {
    const { priya, house } = await household();
    await priya("POST", "/bills", { description: "Parking", amount: 5000, payerId: 1, day: 5, split });
    assert.equal((await priya("DELETE", "/members/2")).status, 409);
    assert.equal((await house()).bills.length, 1);
  }
});

test("anyone can edit a note, but not over a change they haven't seen", async () => {
  const { priya, theo, on, house } = await household();
  assert.equal((await priya("POST", "/notes", { title: " ", body: "x" })).status, 400);
  assert.equal((await priya("POST", "/notes", { title: "Wi-Fi", body: "x".repeat(5001) })).status, 400);
  await priya("POST", "/notes", { title: "Wi-Fi", body: "Network: Alder\nPassword: old" });
  await priya("POST", "/notes", { title: "bins", body: "" });
  assert.deepEqual((await house(theo)).notes.map((n) => n.title), ["bins", "Wi-Fi"]);

  on("2026-12-30");
  assert.equal((await theo("PUT", "/notes/1", { title: "Wi-Fi", body: " Password: new ", revision: 1 })).status, 200);
  const late = await priya("PUT", "/notes/1", { title: "Wi-Fi", body: "Password: other", revision: 1 });
  assert.equal(late.status, 409);
  assert.match(late.data.error, /^Theo changed this note/);
  assert.deepEqual((await house()).notes[1], { id: 1, title: "Wi-Fi", body: " Password: new ", editedBy: 2, editedOn: "2026-12-30", revision: 2 });

  assert.equal((await priya("DELETE", "/members/2")).status, 200);
  assert.equal((await house()).notes[1]!.editedBy, 2);
  assert.equal((await priya("DELETE", "/notes/1/1")).status, 409);
  assert.equal((await priya("DELETE", "/notes/1/2")).status, 200);
  assert.equal((await priya("DELETE", "/notes/1/2")).status, 404);
  assert.equal((await priya("PUT", "/notes/1", { title: "Wi-Fi", body: "", revision: 2 })).status, 404);

  await priya("DELETE", "/notes/2/1");
  await priya("POST", "/notes", { title: "Landlord", body: "" });
  assert.equal((await priya("PUT", "/notes/2", { title: "bins", body: "", revision: 1 })).status, 404);
  assert.deepEqual((await house()).notes.map((n) => n.title), ["Landlord"]);
});

test("supplies learn from running out, and buying splits the cost", async () => {
  const { priya, on, house } = await household();
  await priya("POST", "/supplies", { name: "Toilet roll", lastsDays: 30 });
  on("2027-01-07");
  await priya("POST", "/supplies/1/out");
  await priya("POST", "/supplies/1/out");
  let s = (await house()).supplies[0]!;
  assert.deepEqual([s.lastsDays, s.out, s.needed], [20, true, true]);
  await priya("POST", "/supplies/1/bought", { amount: 600 });
  const h = await house();
  s = h.supplies[0]!;
  assert.deepEqual([s.daysLeft, s.out, s.needed], [20, false, false]);
  assert.deepEqual(h.transfers, [{ from: 2, to: 1, amount: 300 }]);
});

test("an item that lasts days isn't flagged right after buying it, and runs low only once", async () => {
  const { db, priya, house } = await household();
  await priya("POST", "/supplies", { name: "Milk", lastsDays: 3 });
  assert.equal((await house()).supplies[0]!.needed, false);
  const days = ["2026-12-28", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"];
  assert.deepEqual(days.map((d) => reminderFor(db, 1, d)), ["", "", "Running low: Milk", "", ""]);
});

test("invites work once; a reset replaces the password and ends old sessions", async () => {
  const { priya, theo, client } = await household();
  const invite = (await priya("POST", "/invites")).data.path.replace("/join", "/invites");
  const sam = { name: "Sam", color: "#7dbbf2", password: "password4" };
  assert.equal((await client()("POST", invite, { ...sam, color: "#f3776f" })).status, 409);
  assert.equal((await client()("POST", invite, sam)).status, 200);
  assert.equal((await client()("POST", invite, { ...sam, name: "Mo", color: "#f19cc3" })).status, 404);
  assert.equal((await theo("POST", "/members/1/reset")).status, 403);
  assert.equal((await theo("POST", "/invites")).status, 403);
  const reset = (await priya("POST", "/members/2/reset")).data.path.replace("/join", "/invites");
  assert.equal((await client()("POST", reset, { password: "brand-new-one" })).status, 200);
  assert.equal((await theo("GET", "/house")).status, 401);
  assert.equal((await theo("POST", "/login", { name: "theo", password: "password2" })).status, 401);
  assert.equal((await theo("POST", "/login", { name: "theo", password: "brand-new-one" })).status, 200);
});

test("password guessing is cut off", async () => {
  const { client, on } = await household();
  const guess = client();
  const statuses = (await Promise.all(Array.from({ length: 12 }, () => guess("POST", "/login", { name: "Priya", password: "wrong" })))).map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 401).length, 10);
  assert.equal((await guess("POST", "/login", { name: "Priya", password: "password1" })).status, 429);
  on("2026-12-29");
  assert.equal((await guess("POST", "/login", { name: "Priya", password: "password1" })).status, 200);
});

test("signing in answers the same for names nobody has", async () => {
  const { client } = await household();
  const answers = async (name: string) => {
    const all = [];
    for (let i = 0; i < 12; i++) all.push(await client()("POST", "/login", { name: i % 2 ? name : name.toUpperCase(), password: "wrong" }));
    return all;
  };
  const real = await answers("Priya");
  assert.deepEqual(real.map((r) => r.status), [...Array(10).fill(401), 429, 429]);
  assert.deepEqual(await answers("Stranger"), real);
});

test("wrong tries at one name don't count against a housemate whose name differs only by É and é", async () => {
  const { client, theo, join } = await household();
  assert.equal((await join(client(), "Éva", "#7dbbf2")).status, 200);
  assert.equal((await join(theo, "éva", "#f19cc3")).status, 200);
  for (let i = 0; i < 11; i++) await client()("POST", "/login", { name: "Éva", password: "wrong" });
  assert.equal((await client()("POST", "/login", { name: "Éva", password: "password2" })).status, 429);
  assert.equal((await client()("POST", "/login", { name: "éva", password: "password2" })).status, 200);
});

test("a flood of made-up names is turned away, and sign-in works again once it stops", async () => {
  const { client } = await household();
  const flood = await Promise.all(Array.from({ length: 60 }, (_, i) => client()("POST", "/login", { name: `Stranger ${i}`, password: "wrong" })));
  assert.deepEqual([...new Set(flood.map((r) => r.status))].sort(), [401, 503]);
  assert.equal((await client()("POST", "/login", { name: "Priya", password: "password1" })).status, 200);
});

test("a right password doesn't wipe out earlier wrong ones", async () => {
  const { client } = await household();
  const login = async (password: string) => (await client()("POST", "/login", { name: "Priya", password })).status;
  for (let i = 0; i < 9; i++) assert.equal(await login("wrong"), 401);
  assert.deepEqual([await login("password1"), await login("password1"), await login("wrong"), await login("password1")], [200, 200, 401, 429]);
});

test("someone holding a signed-in device can't keep guessing its password", async () => {
  const { priya, theo, on } = await household();
  const change = async (as: typeof priya, color: string, currentPassword?: string) =>
    (await as("PUT", "/me", { color, ntfyTopic: "", paypal: "", venmo: "", zelle: "", ...(currentPassword && { currentPassword, newPassword: "brand-new-one" }) })).status;
  for (let i = 0; i < 10; i++) assert.equal(await change(priya, "#edbd45", "wrong"), 400);
  assert.equal(await change(priya, "#edbd45", "password1"), 429);
  assert.equal(await change(priya, "#edbd45"), 200);
  assert.equal(await change(theo, "#f3776f", "password2"), 200);
  on("2026-12-29");
  assert.equal(await change(priya, "#edbd45", "password1"), 200);
});

test("reminders go once a day, on the due day and the day after, only to whoever's turn it is", async () => {
  const { db, priya, theo } = await household();
  await priya("POST", "/chores", chore());
  await priya("PUT", "/me", { color: "#edbd45", ntfyTopic: "priya-topic", paypal: "", venmo: "", zelle: "" });
  await theo("PUT", "/me", { color: "#f3776f", ntfyTopic: "theo-topic", paypal: "", venmo: "", zelle: "" });
  const got: { topic: string; title: string; message: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => { got.push(JSON.parse(body)); res.end("{}"); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const ntfy = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  try {
    for (const at of ["2026-12-29T19:00", "2026-12-30T09:00", "2026-12-30T18:00", "2026-12-30T18:01", "2026-12-31T18:00", "2027-01-01T18:00"]) {
      await sendReminders(db, ntfy, new Date(`${at}:00Z`));
    }
  } finally {
    server.close();
  }
  assert.ok(!JSON.stringify(got).includes("Alder"), "the house name stays private");
  assert.deepEqual(got.map((g) => [g.topic, g.message]), [["priya-topic", "Due today: Bins"], ["priya-topic", "Still to do: Bins"]]);
});

test("correcting the only failed route recovers today's daily reminder but not old activity", async () => {
  const { db, priya, theo, clock } = await household();
  clock.now = new Date("2026-12-30T17:30:00Z");
  await priya("POST", "/chores", chore());
  await priya("PUT", "/me", { ntfyTopic: "broken" });
  await priya("PUT", "/me/notifications", { notes: true });
  await theo("POST", "/notes", { title: "Keys", body: "" });
  const attempts: string[][] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk)).on("end", () => {
      const { topic, message } = JSON.parse(body);
      attempts.push([topic, message]);
      res.writeHead(topic === "broken" ? 503 : 200).end();
    });
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const tick = (minute: number) => sendReminders(db, { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
    new Date(Date.UTC(2026, 11, 30, 18, minute)));
  try {
    await tick(0);
    await tick(1);
    await priya("PUT", "/me", { ntfyTopic: "corrected" });
    await tick(2);
    await priya("PUT", "/me", { ntfyTopic: "another" });
    await tick(3);
    assert.deepEqual(attempts, [
      ["broken", "A housemate added a note.\nDue today: Bins"],
      ["broken", "A housemate added a note.\nDue today: Bins"],
      ["corrected", "Due today: Bins"],
    ]);
  } finally {
    server.close();
  }
});

test("ntfy batches private activity separately from the daily digest and never forwards queued alerts to a new topic", async () => {
  const { db, priya, theo, clock } = await household();
  clock.now = new Date("2026-12-30T08:59:00Z");
  const got: { topic: string; message: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => { got.push(JSON.parse(body)); res.end("{}"); });
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const ntfy = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  const at = (time: string) => sendReminders(db, ntfy, new Date(`2026-12-30T${time}:00Z`));
  try {
    await priya("PUT", "/me", { ntfyTopic: "first" });
    await priya("PUT", "/me/notifications", { notes: true, supplies: true });
    await priya("POST", "/chores", chore());
    const add = () => theo("POST", "/notes", { title: "Passwords", body: "Private" });
    await add();
    await priya("PUT", "/me", { ntfyTopic: "second" });
    await at("09:00");
    assert.deepEqual(got, []);
    await add();
    await add();
    await theo("POST", "/supplies", { name: "Milk", lastsDays: 1 });
    await theo("POST", "/supplies/1/out");
    await at("09:01");
    await at("09:02");
    await at("18:00");
    assert.deepEqual(got.map(({ topic, message }) => [topic, message]), [
      ["second", "A housemate added a note. (×2)\nA housemate marked a supply as out."],
      ["second", "Due today: Bins"],
    ]);
  } finally {
    server.close();
  }
});

test("changing the house currency keeps every number, and is refused where it couldn't", async () => {
  const { priya, house } = await household();
  const settings = (currency: string) => priya("PUT", "/house", { name: "Alder", timezone: "UTC", reminderHour: 18, currency });
  assert.equal((await settings("KRW")).status, 200);
  const draft = { description: "Shop", currency: "GBP", amount: 1234, payerId: 1, date: "2026-12-28", split: { equally: [1, 2] } };
  assert.equal((await priya("POST", "/expenses", draft)).status, 409);
  assert.deepEqual((await house()).expenses, []);
  assert.equal((await settings("GBP")).status, 200);
  await priya("POST", "/expenses", { description: "Shop", amount: 1001, payerId: 1, date: "2026-12-28", split: { equally: [1, 2] } });
  const before = (await house()).expenses;
  assert.equal((await settings("USD")).status, 200);
  assert.equal((await settings("KRW")).status, 409);
  const payment = { from: 2, to: 1, amount: 500, after: (await house()).ledger, currency: "GBP" };
  assert.equal((await priya("POST", "/payments", payment)).status, 409);
  const h = await house();
  assert.equal(h.currency, "USD");
  assert.deepEqual(h.expenses, before);
});

test("receipts are private JPEGs that go when their expense does", async () => {
  const { app, db, priya } = await household();
  const e = { description: "Shop", amount: 100, payerId: 1, date: "2026-12-28", split: { equally: [1, 2] } };
  assert.equal((await priya("POST", "/expenses", { ...e, receipt: Buffer.from("<svg onload=alert(1)>").toString("base64") })).status, 400);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString("base64");
  assert.equal((await priya("POST", "/expenses", { ...e, receipt: jpeg })).data.expenses[0].hasReceipt, true);
  assert.equal((await priya("PUT", "/expenses/1", { ...e, description: "Still there" })).data.expenses[0].hasReceipt, true);
  assert.equal((await app.request("/api/expenses/1/receipt")).status, 401);
  await priya("DELETE", "/expenses/1");
  assert.equal(db.get<{ n: number }>("SELECT count(*) AS n FROM receipts")!.n, 0);
});

test("colours too close to a housemate's, or too dark, are refused", async () => {
  const { client, join } = await household();
  assert.equal((await join(client(), "Sam", "#f27870")).status, 409);
  assert.equal((await join(client(), "Sam", "#101030")).status, 400);
  assert.equal((await join(client(), "Sam", "#457cfd")).status, 200);
});

test("a photo is kept until it's changed or removed, and has to be a small JPEG", async () => {
  const { priya, house } = await household();
  const me = { color: "#edbd45", ntfyTopic: "", paypal: "", venmo: "", zelle: "" };
  const avatar = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString("base64");
  const stored = async () => (await house()).members[0]!.avatar;
  await priya("PUT", "/me", { ...me, avatar });
  await priya("PUT", "/me", me);
  assert.equal(await stored(), avatar);
  assert.equal((await priya("PUT", "/me", { ...me, avatar: Buffer.from("<svg/>").toString("base64") })).status, 400);
  assert.equal((await priya("PUT", "/me", { ...me, avatar: "/9j/" + "A".repeat(60_000) })).status, 400);
  await priya("PUT", "/me", { ...me, avatar: null });
  assert.equal(await stored(), null);
});

test("payment names are tidied, and junk is refused", async () => {
  const { priya, house } = await household();
  const me = { color: "#edbd45", ntfyTopic: "", paypal: "https://paypal.me/PriyaP/", venmo: "@priya-p", zelle: "priya@example.com" };
  await priya("PUT", "/me", me);
  const { paypal, venmo, zelle } = (await house()).members[0]!;
  assert.deepEqual([paypal, venmo, zelle], ["PriyaP", "priya-p", "priya@example.com"]);
  assert.equal((await priya("PUT", "/me", { ...me, name: "THEO" })).status, 409, "names are still unique");
  assert.equal((await priya("PUT", "/me", { ...me, name: "  " })).status, 400);
  assert.equal((await priya("PUT", "/me", { ...me, name: "Pri" })).data.members[0].name, "Pri");
  assert.equal((await priya("PUT", "/me", me)).data.members[0].name, "Pri", "an older tab doesn't send a name");
  assert.equal((await priya("PUT", "/me", { ...me, name: "PRI" })).data.members[0].name, "PRI", "capitals can change");
  assert.equal((await priya("PUT", "/me", { ...me, paypal: "javascript:alert(1)" })).status, 400);
  assert.equal((await priya("PUT", "/me", { ...me, zelle: "not a phone" })).status, 400);
});

test("a version 1 database keeps its turns, colours and money", () => {
  const path = joinPath(mkdtempSync(joinPath(tmpdir(), "hearth-")), "old.db");
  const old = new DatabaseSync(path);
  old.exec(`${migrations[0]};
    INSERT INTO house VALUES (1, 'Alder', 'GBP', 'UTC', 18);
    INSERT INTO members (id, name, color, password_hash, is_host) VALUES (1, 'Priya', 'mustard', '', 1), (2, 'Theo', 'red', '', 0);
    INSERT INTO chores VALUES (1, 'Bins', 1, 2, 2974);
    INSERT INTO rotation VALUES (1, 0, 1), (1, 1, 2);
    INSERT INTO completions VALUES (1, 2974);
    INSERT INTO handovers VALUES (1, 2975, 1);
    INSERT INTO expenses VALUES (1, 'Shop', 1000, 1, '2026-12-28', 0);
    INSERT INTO shares VALUES (1, 1, 500), (1, 2, 500);
    PRAGMA user_version = 1`);
  old.close();
  const db = new Db(path);
  const h = snapshot(db, 1, new Date("2026-12-28T12:00:00Z"), "");
  const c = h.chores[0]!;
  assert.deepEqual(c.schedule, { kind: "week", every: 1, days: [2] });
  assert.deepEqual(c.weeks.map((w) => w.map((t) => [t.due, t.memberId, t.done])), [[["2026-12-30", 1, true]], [["2027-01-06", 1, false]], [["2027-01-13", 1, false]], [["2027-01-20", 2, false]]]);
  assert.deepEqual(h.members.map((m) => m.color), ["#edbd45", "#f3776f"]);
  assert.deepEqual([h.expenses[0]!.amount, h.transfers], [1000, [{ from: 2, to: 1, amount: 500 }]]);
});

test("a vision model reads receipts, its key stays on the server, and never follows a new address", async () => {
  const { priya, theo, house } = await household();
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString("base64");
  const seen: { key?: string; image: string }[] = [];
  let answer = { status: 200, body: {} as unknown };
  const says = (content: string) => { answer = { status: 200, body: { choices: [{ message: { content } }] } }; };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      seen.push({ key: req.headers.authorization, image: JSON.parse(body).messages[0].content[1].image_url.url });
      if (answer.status === 307 && req.url !== "/other") {
        res.writeHead(307, { location: "/other" }).end();
        return;
      }
      res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const read = () => theo("POST", "/receipts/read", { image: jpeg, provider: base });
  try {
    assert.equal((await read()).status, 409);
    assert.equal((await theo("PUT", "/house/vision", { url: base, model: "m", key: "secret" })).status, 403);
    assert.equal((await priya("PUT", "/house/vision", { url: "file:///etc/passwd", model: "m" })).status, 400);
    const saved = await priya("PUT", "/house/vision", { url: `${base}/chat/completions`, model: "m", key: "secret" });
    assert.deepEqual(saved.data.vision, { url: base, model: "m", hasKey: true });
    assert.ok(!JSON.stringify(await house()).includes("secret"));
    assert.equal((await theo("POST", "/receipts/read", { image: jpeg, provider: base, currency: "JPY" })).status, 409);
    assert.equal(seen.length, 0);

    says('<think>{"total": "9"}</think>\n```json\n{"shop": "Tesco", "total": "1204.50", "date": "2026-12-24"}\n```');
    assert.deepEqual((await read()).data, { shop: "Tesco", amount: 120450, date: "2026-12-24" });
    assert.deepEqual(seen.at(-1), { key: "Bearer secret", image: `data:image/jpeg;base64,${jpeg}` });
    says('{"shop": null, "total": "about 12", "date": "2031-01-01"}');
    assert.deepEqual((await read()).data, { shop: null, amount: null, date: null });
    says("I can't see any image.");
    assert.equal((await read()).status, 502);
    answer = { status: 307, body: {} };
    const beforeRedirect = seen.length;
    assert.equal((await read()).status, 502);
    assert.equal(seen.length, beforeRedirect + 1, "don't forward the receipt through a redirect");
    answer = { status: 401, body: { error: { message: "bad key secret" } } };
    assert.deepEqual(await read(), { status: 502, data: { error: "The vision service rejected the API key." } });

    await priya("PUT", "/house/vision", { url: base, model: "other" });
    assert.equal((await house()).vision!.hasKey, true);
    await priya("PUT", "/house/vision", { url: base.replace("127.0.0.1", "localhost"), model: "other" });
    assert.equal((await house()).vision!.hasKey, false);
    const count = seen.length;
    assert.equal((await read()).status, 409, "don't forward a photo to a different provider");
    assert.equal(seen.length, count);
    await priya("DELETE", "/house/vision");
    assert.equal((await house()).vision, null);
  } finally {
    server.close();
  }
  await priya("PUT", "/house/vision", { url: base, model: "m" });
  assert.match((await read()).data.error, /Couldn't reach/);
});

test("model lists keep only models that can see, whichever way the service says so", () => {
  const ids = (entries: unknown[]) => { const r = pickModels(entries); return [r.sure, ...r.models.map((m) => m.id)]; };
  assert.deepEqual(ids([
    { id: "a/eyes", name: "Eyes", architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } },
    { id: "a/eyes:batch", name: "Eyes (batch)", architecture: { input_modalities: ["image"], output_modalities: ["text"] } },
    { id: "a/blind", name: "Blind", architecture: { input_modalities: ["text"], output_modalities: ["text"] } },
    { id: "a/painter", name: "Painter", architecture: { input_modalities: ["image"], output_modalities: ["image"] } },
  ]), [true, "a/eyes"]);
  assert.deepEqual(ids([
    { id: "claude-x", display_name: "Claude X", capabilities: { image_input: { supported: true }, batch: { supported: true } } },
    { id: "claude-y", display_name: "Claude Y", capabilities: { image_input: { supported: false } } },
  ]), [true, "claude-x"]);
  assert.deepEqual(ids([{ id: "gpt-10" }, { id: "gpt-9" }, { id: "text-embedding-3" }, { id: "whisper-1" }, { junk: 1 }]), [false, "gpt-9", "gpt-10"]);
});

test("Ollama is asked what its models can do, one by one if its list doesn't say", async () => {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      const answers: Record<string, unknown> = {
        "/v1/models": { data: [{ id: "llava" }, { id: "llama" }] },
        "/api/tags": { models: [{ name: "llava" }, { name: "llama", capabilities: ["completion"] }] },
        "/api/show": { capabilities: body.includes("llava") ? ["completion", "vision"] : [] },
      };
      res.end(JSON.stringify(answers[req.url!]));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    assert.deepEqual(await listModels(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, null), { sure: true, models: [{ id: "llava", name: "llava" }] });
  } finally {
    server.close();
  }
});

test("removing a housemate or a bill on the day it's due still adds that day's bill", async () => {
  for (const [path, status] of [["/members/2", 409], ["/bills/1", 200]] as const) {
    const { priya, on, house } = await household();
    await priya("POST", "/bills", { description: "Rent", amount: 1000, payerId: 1, day: 5, split: { equally: [1, 2] } });
    on("2027-01-05");
    assert.equal((await priya("DELETE", path)).status, status);
    assert.deepEqual((await house()).expenses.map((e) => e.date), ["2027-01-05"]);
  }
});

test("checked shares survive payment undo and never cover another share, even at the same price", async () => {
  const { priya, theo, house } = await household();
  const expense = { amount: 1000, payerId: 1, date: "2026-12-28", split: { equally: [2] } };
  for (const description of ["Rent", "Water", "Gas"]) await priya("POST", "/expenses", { ...expense, description });
  const items = async (amount: number) => (await theo("GET", `/payment-items?from=2&to=1&amount=${amount}`)).data;
  const [gas, water, rent] = await items(3000);
  const payment = { from: 2, to: 1, after: (await house()).ledger, amount: 1000, items: [water] };
  const submit = (over = {}) => theo("POST", "/payments", { ...payment, ...over });
  assert.equal((await submit({ amount: 2000, items: [rent, rent] })).status, 409);
  assert.equal((await submit({ items: [gas, rent] })).status, 400);
  assert.equal((await submit({ items: [{ ...water, amount: 900 }], amount: 900 })).status, 409);
  assert.equal((await submit({ from: 1, to: 2 })).status, 409);
  const saved = await submit();
  assert.equal(saved.status, 200);
  assert.equal(saved.data.expenses[0]!.note, "Water");
  assert.deepEqual(await items(2000), [gas, rent]);
  assert.equal((await submit({ items: [water, rent], amount: 2000 })).status, 409);
  const id = saved.data.expenses[0]!.id;
  assert.equal((await theo("DELETE", `/expenses/${id}`)).status, 200);
  assert.deepEqual(await items(3000), [gas, water, rent]);
  const deletion = (await priya("GET", "/history")).data.events[0]!;
  assert.equal((await priya("POST", `/history/${deletion.id}/undo`)).status, 200);
  assert.deepEqual(await items(2000), [gas, rent]);
  await priya("PUT", `/expenses/${gas!.id}`, { ...expense, description: "Changed" });
  assert.equal((await submit({ items: [gas], after: (await house()).ledger })).status, 409);
  assert.equal((await submit({ amount: 250, items: undefined })).status, 200);
  assert.deepEqual((await items(1750)).map((i) => [i.description, i.amount]), [["Changed", 1000], ["Rent", 750]]);
});

test("two screens can pay different equal shares, but a manual payment still checks the total", async () => {
  const { priya, theo, house } = await household();
  for (const description of ["Water", "Trash"]) {
    await priya("POST", "/expenses", { description, payerId: 1, amount: 5000, date: "2026-12-28", split: { equally: [2] } });
  }
  const { ledger: after } = await house();
  const [trash, water] = (await theo("GET", "/payment-items?from=2&to=1&amount=10000")).data;
  const payment = { from: 2, to: 1, amount: 5000, after };
  assert.equal((await theo("POST", "/payments", { ...payment, items: [water] })).status, 200);
  assert.equal((await priya("POST", "/payments", payment)).status, 409);
  assert.equal((await priya("POST", "/payments", { ...payment, items: [trash] })).status, 200);
  assert.deepEqual((await house()).transfers, []);
  await priya("DELETE", "/expenses/3");
  const deletion = (await priya("GET", "/history")).data.events[0]!;
  await priya("DELETE", "/expenses/4");
  const reopened = { ...payment, after: (await house()).ledger };
  await theo("POST", "/payments", { ...reopened, items: [trash] });
  assert.equal((await priya("POST", `/history/${deletion.id}/undo`)).status, 200);
  assert.deepEqual((await house()).transfers, []);
});

test("both installments on a corrected share can be restored in either order", async () => {
  const { priya, house } = await household();
  const water = { description: "Water", amount: 4000, payerId: 1, date: "2026-12-28", split: { equally: [2] } };
  const pay = async (amount: number) => {
    const items = (await priya("GET", `/payment-items?from=2&to=1&amount=${amount}`)).data;
    const result = await priya("POST", "/payments", { from: 2, to: 1, amount, items, after: (await house()).ledger });
    assert.equal(result.status, 200);
    return result.data.expenses[0]!.id;
  };
  await priya("POST", "/expenses", water);
  const first = await pay(4000);
  await priya("PUT", "/expenses/1", { ...water, amount: 10000 });
  const second = await pay(6000);
  const remove = async (id: number) => {
    assert.equal((await priya("DELETE", `/expenses/${id}`)).status, 200);
    return (await priya("GET", "/history")).data.events[0]!.id;
  };
  for (const reverse of [true, false]) {
    const deleted = [await remove(first), await remove(second)];
    for (const id of reverse ? deleted.reverse() : deleted) {
      const event = (await priya("GET", "/history")).data.events.find((e) => e.id === id)!;
      assert.equal(event.canUndo, true);
      assert.equal((await priya("POST", `/history/${id}/undo`)).status, 200);
    }
    assert.deepEqual((await house()).transfers, []);
  }
});

test("editing a replacement payment's note doesn't let a deleted payment come back", async () => {
  const { priya, house } = await household();
  await priya("POST", "/expenses", { description: "Water", amount: 4000, payerId: 1, date: "2026-12-28", split: { equally: [2] } });
  const items = (await priya("GET", "/payment-items?from=2&to=1&amount=4000")).data;
  const pay = async () => {
    const result = await priya("POST", "/payments", { from: 2, to: 1, amount: 4000, items, after: (await house()).ledger });
    assert.equal(result.status, 200);
    return result.data.expenses[0]!.id;
  };
  const first = await pay();
  assert.equal((await priya("DELETE", `/expenses/${first}`)).status, 200);
  const deletion = (await priya("GET", "/history")).data.events[0]!;
  const replacement = await pay();
  assert.equal((await priya("PUT", `/expenses/${replacement}/note`, { note: "Paid twice" })).status, 200);
  const event = (await priya("GET", "/history")).data.events.find((e) => e.id === deletion.id)!;
  assert.equal(event.canUndo, false);
  assert.equal((await priya("POST", `/history/${deletion.id}/undo`)).status, 409);
  assert.deepEqual((await house()).transfers, []);
});

test("editing one installment's note doesn't block restoring another", async () => {
  const { priya, house } = await household();
  await priya("POST", "/expenses", { description: "Water", amount: 4000, payerId: 1, date: "2026-12-28", split: { equally: [2] } });
  const pay = async () => {
    const result = await priya("POST", "/payments", { from: 2, to: 1, amount: 2000, after: (await house()).ledger });
    assert.equal(result.status, 200);
    return result.data.expenses[0]!.id;
  };
  const first = await pay();
  const second = await pay();
  assert.equal((await priya("DELETE", `/expenses/${first}`)).status, 200);
  const deletion = (await priya("GET", "/history")).data.events[0]!;
  assert.equal((await priya("PUT", `/expenses/${second}/note`, { note: "Second half" })).status, 200);
  const event = (await priya("GET", "/history")).data.events.find((e) => e.id === deletion.id)!;
  assert.equal(event.canUndo, true);
  assert.equal((await priya("POST", `/history/${deletion.id}/undo`)).status, 200);
  assert.deepEqual((await house()).transfers, []);
});

test("undo can't restore Water while a later combined payment covers Water and Rent", async () => {
  const { priya, theo, house } = await household();
  for (const [description, amount] of [["Water", 5000], ["Rent", 10000]]) {
    await priya("POST", "/expenses", { description, payerId: 1, amount, date: "2026-12-28", split: { equally: [2] } });
  }
  const items = (await priya("GET", "/payment-items?from=2&to=1&amount=15000")).data;
  const payment = { from: 2, to: 1, amount: 5000, items: [items[1]], after: (await house()).ledger };
  await priya("POST", "/payments", payment);
  await priya("DELETE", "/expenses/3");
  const deletion = (await priya("GET", "/history")).data.events[0]!;
  const canUndo = async () => (await priya("GET", "/history")).data.events.find((e) => e.id === deletion.id)!.canUndo;
  const replacement = { ...payment, amount: 15000, items, after: (await house()).ledger };
  assert.equal((await theo("POST", "/payments", replacement)).status, 200);
  assert.equal(await canUndo(), false);
  assert.equal((await priya("POST", `/history/${deletion.id}/undo`)).status, 409);
  assert.deepEqual((await house()).transfers, []);
  await theo("DELETE", "/expenses/4");
  assert.equal(await canUndo(), true);
  const manual = { ...payment, after: (await house()).ledger, items: undefined };
  assert.equal((await theo("POST", "/payments", manual)).status, 200);
  assert.equal((await priya("POST", "/payments", { ...payment, after: manual.after })).status, 409);
  assert.equal(await canUndo(), false);
});

test("settling an indirect debt doesn't suggest someone else's expenses", async () => {
  const { priya, theo, join, client } = await household();
  await join(client(), "Sam", "#7dbbf2");
  for (const payerId of [1, 2]) {
    await priya("POST", "/expenses", { description: "Shop", amount: 1000, payerId, date: "2026-12-28", split: { equally: [payerId + 1] } });
  }
  const result = await theo("GET", "/payment-items?from=3&to=1&amount=1000");
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, []);
});

test("two screens can't both record a payment, but money already sent always can be", async () => {
  const { priya, theo, client, join, house } = await household();
  const sam = client();
  await join(sam, "Sam", "#7dbbf2");
  const cost = (payerId: number, amount: number, who: number) => priya("POST", "/expenses", { description: "Shop", amount, payerId, date: "2026-12-28", split: { equally: [who] } });
  await cost(1, 1000, 2);
  await cost(3, 600, 2);
  const { transfers, ledger: after } = await house();
  const toSam = transfers.find((t) => t.to === 3)!;
  assert.equal((await theo("POST", "/payments", { ...toSam, after, note: "x".repeat(501) })).status, 400);
  assert.equal((await theo("POST", "/payments", { ...toSam, after, note: " Groceries " })).status, 200);
  assert.equal((await sam("POST", "/payments", { ...toSam, after })).status, 409);
  assert.equal((await sam("GET", "/history")).data.events[0]!.after!.note, "Groceries");
  assert.deepEqual((await house()).transfers, [{ from: 2, to: 1, amount: 1000 }]);
  // Theo's screen still suggested paying Priya when a new cost changed the plan.
  await cost(2, 700, 1);
  assert.equal((await theo("POST", "/payments", { from: 2, to: 1, amount: 1000, after })).status, 200);
  assert.deepEqual((await house()).transfers, [{ from: 1, to: 2, amount: 700 }]);
  // A second, separate payment of the same size is fine once the first is on screen.
  assert.equal((await sam("POST", "/payments", { ...toSam, after: (await house()).ledger })).status, 200);
});

test("old editors can't change or delete a newer record, even after a replacement", async () => {
  const { priya, theo, house } = await household();
  const expense = { description: "Shop", amount: 700, payerId: 1, date: "2026-12-28", split: { equally: [2] } };
  for (const [path, body, changed] of [
    ["/expenses", expense, { ...expense, amount: 800 }],
    ["/bills", { ...expense, day: 5 }, { ...expense, day: 6 }],
    ["/supplies", { name: "Tea", lastsDays: 7 }, { name: "Tea", lastsDays: 9 }],
    ["/chores", chore(), chore({ name: "Recycling" })],
  ] as const) {
    const table = path.slice(1) as "expenses" | "bills" | "supplies" | "chores";
    assert.equal((await priya("POST", path, body)).status, 200);
    const old = (await house(theo))[table][0]!;
    const url = `${path}/${old.id}`;
    assert.equal((await theo("DELETE", url, undefined, { "if-match": "" })).status, 409);
    assert.equal((await priya("PUT", url, changed)).status, 200);
    assert.equal((await theo("PUT", url, body)).status, 409);
    assert.equal((await theo("DELETE", url)).status, 409);
    assert.equal((await priya("DELETE", url)).status, 200);
    const replacement = await priya("POST", path, changed);
    assert.notEqual(replacement.data[table][0]!.id, old.id);
    assert.equal((await theo("DELETE", url)).status, 404);
    assert.equal((await house())[table].length, 1);
  }
});

test("a lost response can be retried, even after restocking changed the revision", async () => {
  const { priya, house } = await household();
  const expense = { description: "Shop", amount: 600, payerId: 1, date: "2026-12-28", split: { equally: [2] } };
  const supply = (await priya("POST", "/supplies", { name: "Tea", lastsDays: 14 })).data.supplies[0]!;
  for (const [path, input] of [
    ["/expenses", expense],
    ["/supplies/1/bought", { amount: 200 }],
    ["/bills", { ...expense, day: 1 }],
    ["/payments", { from: 2, to: 1, amount: 700, after: 2 }],
  ] as const) {
    const headers = { "idempotency-key": randomUUID(), "if-match": `"${supply.revision}"` };
    assert.equal((await priya("POST", path, input, { "idempotency-key": "" })).status, 400);
    assert.equal((await priya("POST", path, input, headers)).status, 200);
    assert.equal((await priya("POST", path, input, headers)).status, 200);
    assert.equal((await priya("POST", path, { ...input, amount: 999 }, headers)).status, 409);
  }
  const h = await house();
  assert.deepEqual(h.transfers, []);
  assert.equal(h.bills.length, 1);
  assert.equal(h.expenses.length, 3);
  assert.equal((await priya("GET", "/history")).data.events.length, 3);
});

test("edits and deletions retain actor and shares, and undo cannot overwrite later changes", async () => {
  const { priya, theo, house } = await household();
  const expense = { description: "Shop", amount: 600, payerId: 1, date: "2026-12-28", split: { equally: [2] }, receipt: "/9j/AA==" };
  await priya("POST", "/expenses", expense);
  await house(theo);
  await theo("PUT", "/expenses/1", { ...expense, payerId: 2, split: { equally: [1] }, receipt: null });
  const [edit, added] = (await priya("GET", "/history")).data.events;
  assert.deepEqual([edit!.actor, added!.actor, edit!.before!.shares[0]!.amount], [2, 1, 600]);
  assert.deepEqual((await house()).transfers, [{ from: 1, to: 2, amount: 600 }]);
  assert.equal((await priya("POST", `/history/${edit!.id}/undo`)).status, 200);
  assert.equal((await theo("POST", `/history/${edit!.id}/undo`)).status, 409);
  assert.equal((await theo("DELETE", "/expenses/1")).status, 409);
  const original = (await house()).expenses[0]!;
  assert.equal(original.hasReceipt, true);
  assert.equal((await priya("DELETE", "/expenses/1")).status, 200);
  const [removed] = (await theo("GET", "/history")).data.events;
  assert.equal(removed!.after, null);
  assert.equal((await theo("POST", `/history/${removed!.id}/undo`)).status, 200);
  const restored = await house();
  assert.notEqual(restored.expenses[0]!.revision, original.revision);
  assert.deepEqual(restored.transfers, [{ from: 2, to: 1, amount: 600 }]);
  assert.equal(restored.expenses[0]!.hasReceipt, true);
});

test("handovers and restocks invalidate forms left open on another device", async () => {
  const { priya, theo, house } = await household();
  await priya("POST", "/chores", chore());
  await priya("POST", "/supplies", { name: "Milk", lastsDays: 4 });
  const old = await house(theo);
  const path = `/chores/1/turns/${old.chores[0]!.next.due}`;
  await priya("PUT", path, { memberId: 2 });
  await priya("POST", "/supplies/1/bought", { amount: 200 });
  assert.equal((await theo("PUT", path, { done: true })).status, 409);
  assert.equal((await theo("POST", "/supplies/1/out")).status, 409);
  assert.equal((await theo("POST", "/supplies/1/bought", { amount: 200 })).status, 409);
  const current = await house();
  assert.equal(current.expenses.length, 1);
  assert.equal(current.chores[0]!.next.memberId, 2);
  assert.equal(current.supplies[0]!.out, false);
});

test("a bill catches up once, including history, before a cached house can be reused", async () => {
  const { priya, on } = await household();
  const { data: h } = await priya("POST", "/bills", { description: "Rent", amount: 2000, payerId: 1, day: 1, split: { equally: [1, 2] } });
  on("2027-01-01");
  const response = await priya("GET", "/house", undefined, { "if-none-match": `"1:${h.version}:2027-01-01"` });
  assert.equal(response.status, 200);
  assert.equal(response.data.expenses[0]!.description, "Rent");
  assert.equal((await priya("GET", "/history")).data.events[0]!.actor, null);
  assert.equal((await priya("GET", "/house", undefined, { "if-none-match": `"1:${response.data.version}:2027-01-01"` })).status, 304);
});

test("an old reset link stops working on replacement or a password change", async () => {
  const { priya, theo, client } = await household();
  const reset = async () => (await priya("POST", "/members/2/reset")).data.path.replace("/join", "/invites");
  const old = await reset(), latest = await reset();
  assert.equal((await client()("GET", old)).status, 404);
  assert.equal((await client()("GET", latest)).status, 200);
  assert.equal((await theo("PUT", "/me", { currentPassword: "password2", newPassword: "not-the-old-one" })).status, 200);
  assert.equal((await client()("POST", latest, { password: "another-one" })).status, 404);
});

test("only the debtor gets the payee's contact, and a changed household can't silently change a split", async () => {
  const { priya, theo, client, join, house } = await household();
  const ada = client();
  await priya("PUT", "/me", { paypal: "Priya" });
  await join(ada, "Ada", "#64c08f");
  const shop = { description: "Shop", amount: 600, payerId: 1, date: "2026-12-28", split: { equally: [1, 2] } };
  assert.equal((await theo("POST", "/expenses", { ...shop, members: [1, 2] })).status, 409);
  await priya("POST", "/expenses", shop);
  assert.equal((await house(theo)).members[0]!.paypal, "Priya");
  assert.equal((await house(ada)).members[0]!.paypal, null);
  await theo("POST", "/payments", { from: 2, to: 1, amount: 300, after: 1 });
  assert.equal((await house(theo)).members[0]!.paypal, null);
  assert.equal((await theo("PUT", "/me", { paypal: "Wrong" }, { "x-hearth-member": "1" })).status, 409);
});

test("spending pages preserve totals across same-day entries and conditional refresh follows edits and midnight", async () => {
  const { priya, theo, house, on } = await household();
  const shop = { description: "Shop", amount: 100, payerId: 1, date: "2026-12-28", split: { equally: [2] } };
  for (let i = 0; i < 52; i++) await priya("POST", "/expenses", shop);
  const h = await house();
  const tag = { "if-none-match": `"1:${h.version}:${h.today}"` };
  assert.equal((await priya("GET", "/house", undefined, tag)).status, 304);
  assert.equal((await theo("GET", "/house", undefined, tag)).status, 200);
  assert.equal(h.moreExpenses, true);
  assert.equal(h.expenses.length, 50);
  assert.deepEqual(h.transfers, [{ from: 2, to: 1, amount: 5200 }]);
  const last = h.expenses.at(-1)!;
  const url = `/expenses?beforeDate=${last.date}&beforeId=${last.id}&version=${h.version}`;
  const page = (await priya("GET", url)).data;
  assert.deepEqual(page.expenses.map((e) => [e.id, e.shares[0]!.amount]), [[2, 100], [1, 100]]);
  assert.equal(page.moreExpenses, false);
  on("2026-12-29");
  assert.equal((await priya("GET", "/house", undefined, tag)).status, 200);
  on("2026-12-28");
  await priya("PUT", "/expenses/52", { ...shop, amount: 200 });
  assert.equal((await priya("GET", "/house", undefined, tag)).status, 200);
  assert.equal((await priya("GET", url)).status, 409);
});

test("a replacement payment blocks a stale undo but an earlier identical payment doesn't", async () => {
  const { priya, theo, house } = await household();
  const payment = { from: 2, to: 1, amount: 600 };
  await priya("POST", "/expenses", { description: "Shop", amount: 1200, payerId: 1, date: "2026-12-28", split: { equally: [2] } });
  await priya("POST", "/payments", { ...payment, after: 1 });
  await priya("POST", "/payments", { ...payment, after: 2 });
  await priya("DELETE", "/expenses/3");
  const [deleted] = (await priya("GET", "/history")).data.events;
  assert.equal(deleted!.canUndo, true);
  await theo("POST", "/payments", { ...payment, after: 3 });
  assert.equal((await priya("GET", "/history")).data.events.find((e) => e.id === deleted!.id)!.canUndo, false);
  assert.equal((await priya("POST", `/history/${deleted!.id}/undo`)).status, 409);
  assert.deepEqual((await house()).transfers, []);
  await theo("DELETE", "/expenses/4");
  assert.equal((await priya("POST", `/history/${deleted!.id}/undo`)).status, 200);
  assert.deepEqual((await house()).transfers, []);
});

test("a duplicate payment is caught even after an intervening deletion", async () => {
  const { priya, theo, house } = await household();
  const shop = { description: "Shop", amount: 1000, payerId: 1, date: "2026-12-28", split: { equally: [2] } };
  await priya("POST", "/expenses", shop);
  await priya("POST", "/expenses", { ...shop, description: "Mistake" });
  const { ledger: after } = await house();
  await priya("DELETE", "/expenses/2");
  const debt = { from: 2, to: 1, amount: 1000, after };
  assert.equal((await theo("POST", "/payments", debt)).status, 200);
  assert.equal((await priya("POST", "/payments", debt)).status, 409);
});

test("someone who has left can clear an old debt but can't be given a new one", async () => {
  const { priya, house } = await household();
  const shop = { description: "Shop", amount: 1000, payerId: 1, date: "2026-12-28", split: { equally: [2] } };
  await priya("POST", "/expenses", shop);
  await priya("POST", "/payments", { from: 2, to: 1, amount: 1000, after: 1 });
  await priya("DELETE", "/members/2");
  const pay = async () => (await priya("POST", "/payments", { from: 2, to: 1, amount: 1000, after: (await house()).ledger })).status;
  assert.equal(await pay(), 409);
  assert.equal((await priya("POST", "/expenses", shop)).status, 400);
  await priya("DELETE", "/expenses/2");
  const { ledger: after } = await house();
  assert.equal((await priya("POST", "/payments", { from: 1, to: 2, amount: 1000, after })).status, 409);
  assert.equal((await priya("POST", "/payments", { from: 2, to: 1, amount: 1001, after })).status, 409);
  assert.equal(await pay(), 200);
  assert.deepEqual((await house()).transfers, []);
});

test("an item that outlasts its estimate by years can still be edited", async () => {
  const { db, priya, house } = await household();
  await priya("POST", "/supplies", { name: "Light bulbs", lastsDays: 700 });
  db.run("UPDATE supplies SET stocked_on = '2023-01-01'");
  await priya("POST", "/supplies/1/out");
  const { lastsDays } = (await house()).supplies[0]!;
  assert.equal((await priya("PUT", "/supplies/1", { name: "Bulbs", lastsDays })).status, 200);
});

test("signing in with an enormous name is refused like any other", async () => {
  const { client } = await household();
  assert.equal((await client()("POST", "/login", { name: "x".repeat(100_000), password: "wrong" })).status, 401);
});
