import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Db, migrations } from "../src/server/db.ts";
import { capture, record, saveReceipt } from "../src/server/history.ts";
import { saveExpense } from "../src/server/house.ts";

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "hearth-backup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "hearth.db");
  const run = (command: string, file: string, refused?: RegExp) => {
    const result = spawnSync(process.execPath, ["src/server/main.ts", command, file], {
      env: { ...process.env, HEARTH_DB: path, RAILWAY_VOLUME_MOUNT_PATH: "", RAILWAY_ENVIRONMENT_ID: "" },
      encoding: "utf8", timeout: 10_000,
    });
    assert.equal(result.status, refused ? 1 : 0, result.error?.message ?? result.stderr);
    if (refused) assert.match(result.stderr, refused);
    return result.stdout;
  };
  return { dir, path, run, copy: join(dir, "backup.db") };
}

function house(path: string) {
  const db = new Db(path);
  db.run(`INSERT INTO house (id, name, currency, timezone, reminder_hour, vision_key, push_key)
    VALUES (1, 'Alder', 'GBP', 'UTC', 18, 'secret-vision', 'secret-push')`);
  db.run(`INSERT INTO members (id, name, color, password_hash, is_host, ntfy_topic, paypal) VALUES
    (1, 'Priya', '#edbd45', 'secret-hash', 1, 'secret-topic', 'secret-payment'),
    (2, 'Theo', '#f3776f', 'secret-hash', 0, NULL, NULL)`);
  return db;
}

function name(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT name FROM house").get()!.name;
  } finally {
    db.close();
  }
}

test("online backup includes committed WAL changes; offline restore keeps the newer house for rollback", (t) => {
  const { path, dir, run, copy } = workspace(t);
  const db = house(path);
  try {
    db.get("PRAGMA wal_checkpoint(TRUNCATE)");
    db.run("UPDATE house SET name = 'At backup'");
    const id = saveExpense(db, { description: "Tea", date: "2026-01-01", amount: 100, payerId: 1, shares: [{ memberId: 2, amount: 100 }] });
    saveReceipt(db, id, "AQID");
    db.run("INSERT INTO sessions VALUES ('token', 1, 9999999999999)");
    db.run("INSERT INTO push_subscriptions VALUES ('token', 'https://push.example', 'key', 'auth')");
    db.run("INSERT INTO invites VALUES ('link', NULL, 9999999999999)");
    db.run("INSERT INTO alerts VALUES (1, 1, 12345, 'notes', 'A housemate added a note.')");
    db.run("INSERT INTO deliveries (alert_id) VALUES (1)");
    assert.ok(statSync(`${path}-wal`).size > 32);
    run("backup", copy);
    assert.equal(name(copy), "At backup");
    assert.equal(existsSync(`${copy}-wal`), false);
    db.run("UPDATE house SET name = 'Since backup'");
    run("backup", copy, /overwrite/);
    run("restore", copy, /locked|SQLite files|Stop Hearth/);
  } finally {
    db.close();
  }
  const message = run("restore", copy);
  const previous = join(dir, readdirSync(dir).find((file) => file.includes("before-restore"))!, "house.db");
  assert.ok(message.includes(previous));
  assert.equal(name(previous), "Since backup");
  assert.equal(name(path), "At backup");
  const restored = new Db(path);
  try {
    assert.equal(restored.get<{ photo: string }>(`SELECT hex(jpeg) AS photo FROM receipts
      JOIN history_receipts ON id = receipt_id`)!.photo, "010203");
    assert.equal(restored.get("SELECT 1 FROM sessions"), undefined);
    assert.equal(restored.get("SELECT 1 FROM invites"), undefined);
    assert.equal(restored.get("SELECT 1 FROM push_subscriptions"), undefined);
    assert.equal(restored.get("SELECT 1 FROM alerts"), undefined);
    assert.equal(restored.get("SELECT 1 FROM deliveries"), undefined);
    assert.equal(restored.get("SELECT 1 FROM members WHERE ntfy_topic IS NOT NULL"), undefined);
  } finally {
    restored.close();
  }
});

test("restore preserves an unreadable live database and its sidecars without giving them to SQLite", (t) => {
  const { path, dir, run, copy } = workspace(t);
  house(copy).close();
  const suffixes = ["", "-wal", "-shm", "-journal"];
  for (const suffix of suffixes) writeFileSync(path + suffix, `damaged database${suffix}`);
  run("restore", copy);
  const previous = join(dir, readdirSync(dir).find((file) => file.includes("before-restore"))!, "house.db");
  for (const suffix of suffixes) {
    assert.equal(readFileSync(previous + suffix, "utf8"), `damaged database${suffix}`);
    if (suffix) assert.equal(existsSync(path + suffix), false);
  }
  assert.equal(name(path), "Alder");
});

test("restore migrates a private copy into an empty location without changing the backup", (t) => {
  const { path, run, copy } = workspace(t);
  const old = new DatabaseSync(copy);
  old.exec(`${migrations[0]}; PRAGMA user_version = 1;
    INSERT INTO house VALUES (1, 'Alder', 'GBP', 'UTC', 18);
    INSERT INTO members (id, name, color, password_hash, is_host) VALUES (1, 'Priya', 'mustard', '', 1);
    INSERT INTO expenses VALUES (1, 'Tea', 100, 1, '2026-01-01', 0);
    INSERT INTO shares VALUES (1, 1, 100);`);
  old.close();
  const original = readFileSync(copy);
  run("restore", copy);
  assert.deepEqual(readFileSync(copy), original);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, migrations.length);
    assert.equal(db.prepare("SELECT color FROM members").get()!.color, "#edbd45");
    assert.equal(db.prepare("SELECT amount FROM shares").get()!.amount, 100);
  } finally {
    db.close();
  }
});

test("restore refuses corrupt, newer, orphaned and wrong-schema data before replacing anything", (t) => {
  const { path, dir, run, copy } = workspace(t);
  house(path).close();
  const original = readFileSync(path);
  const junk = join(dir, "damaged.db");
  writeFileSync(junk, "not a database");
  run("restore", junk, /database/);
  house(copy).close();
  const bad = new DatabaseSync(copy);
  try {
    bad.exec(`PRAGMA user_version = ${migrations.length + 1}`);
    run("restore", copy, /supported/);
    bad.exec(`PRAGMA user_version = ${migrations.length}; PRAGMA foreign_keys = OFF;
      INSERT INTO invites VALUES ('unclaimed', 99, 0)`);
    run("restore", copy, /integrity/);
    bad.exec("DELETE FROM invites; INSERT INTO balances VALUES (1, 22)");
    run("restore", copy, /balances/);
    bad.exec("DELETE FROM balances; DROP TABLE invites");
    run("restore", copy, /schema/);
  } finally {
    bad.close();
  }
  assert.deepEqual(readFileSync(path), original);
  assert.ok(!readdirSync(dir).some((file) => file.includes("before-restore")));
});

test("JSON includes the full ledger, payment, history and bill splits without house secrets", (t) => {
  const { path, dir, run } = workspace(t);
  const file = join(dir, "house.json");
  const db = house(path);
  try {
    db.run("INSERT INTO sessions VALUES ('secret-session', 1, 0)");
    db.run("INSERT INTO invites VALUES ('secret-invite', NULL, 0)");
    db.run("INSERT INTO notes (title, body, edited_by, edited_on) VALUES ('Wi-Fi', 'secret-network', 1, '2026-01-01')");
    db.run(`INSERT INTO bills (description, amount, payer_id, day, next_on) VALUES ('Gas', 3000, 1, 5, '2026-02-05')`);
    db.run("INSERT INTO bill_members (bill_id, member_id, percent) VALUES (1, 1, 2500), (1, 2, 7500)");
    db.tx(() => {
      for (let i = 0; i < 50; i++) {
        saveExpense(db, { description: `Shop ${i}`, amount: 100, payerId: 1, date: "2026-01-01", shares: [{ memberId: 2, amount: 100 }] });
      }
      const id = saveExpense(db, { description: "Paid", isPayment: true, amount: 5000, payerId: 2, date: "2026-01-02", shares: [{ memberId: 1, amount: 5000 }] });
      db.run("INSERT INTO payment_items SELECT ?, id, amount FROM expenses WHERE NOT is_payment", id);
      record(db, 2, new Date("2026-01-02T12:00:00Z"), null, capture(db, id));
    });
    run("export", file);
  } finally {
    db.close();
  }
  const text = readFileSync(file, "utf8");
  assert.doesNotMatch(text, /secret-|password_hash|vision_key|push_key|token_hash|ntfy_topic|paypal/);
  const data = JSON.parse(text);
  assert.equal(data.house.currency, "GBP");
  assert.equal(data.members[1].name, "Theo");
  assert.equal(data.expenses[0].description, "Shop 0");
  assert.equal(data.expenses[50].is_payment, 1);
  assert.deepEqual(data.payment_items[0], { payment_id: data.expenses[50].id, expense_id: data.expenses[0].id, amount: 100 });
  assert.deepEqual(data.shares[50], { expense_id: data.expenses[50].id, member_id: 1, amount: 5000 });
  assert.equal(data.expense_history[0].after.payerName, "Theo");
  assert.equal(data.bills[0].description, "Gas");
  assert.equal(data.bill_members[1].percent, 7500);
});
