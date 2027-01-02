import {
  chmodSync, createWriteStream, existsSync, linkSync, lstatSync,
  mkdtempSync, realpathSync, renameSync, rmSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { Db, lockHouse, migrations } from "./db.ts";

function schema(db: DatabaseSync) {
  return db.prepare("SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name").all()
    .map(({ sql }) => String(sql).replace(/\s+/g, " "));
}

function checkCopy(path: string) {
  const db = new DatabaseSync(path);
  const expected = new DatabaseSync(":memory:");
  try {
    const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
    if (version < 1 || version > migrations.length) throw new Error("Not a supported Hearth database. Check the file and your Hearth version.");
    // Compare tables, indexes and triggers before running any migrations on the copy.
    expected.exec("PRAGMA foreign_keys = OFF");
    for (let i = 0; i < version; i++) expected.exec(migrations[i]);
    const actual = schema(db);
    const wanted = schema(expected);
    if (actual.length !== wanted.length || actual.some((sql, i) => sql !== wanted[i])) {
      throw new Error("This database doesn't match its Hearth schema.");
    }
    if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" || db.prepare("PRAGMA foreign_key_check").get()) {
      throw new Error("The Hearth database failed its integrity check.");
    }
    if (!db.prepare("SELECT 1 FROM house").get()) throw new Error("There's no house in this database.");
    if (db.prepare(`SELECT 1 FROM expenses e WHERE e.amount IS NOT
        (SELECT sum(amount) FROM shares WHERE expense_id = e.id)`).get()) {
      throw new Error("An expense doesn't match its shares.");
    }
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'balances'").get() && db.prepare(`
      WITH totals AS (
        SELECT member_id, sum(delta) AS amount FROM (
          SELECT payer_id AS member_id, amount AS delta FROM expenses
          UNION ALL SELECT member_id, -amount FROM shares
        ) GROUP BY member_id
      )
      SELECT 1 FROM members m LEFT JOIN totals t ON t.member_id = m.id
        LEFT JOIN balances b ON b.member_id = m.id
      WHERE coalesce(t.amount, 0) != coalesce(b.amount, 0)`).get()) {
      throw new Error("The saved balances don't match the expenses and shares.");
    }
    db.exec("PRAGMA journal_mode = DELETE");
    return version;
  } finally {
    expected.close();
    db.close();
  }
}

// Only include named fields: sessions, passwords, payment handles, push and vision keys stay private.
function* exportHouse(db: DatabaseSync) {
  db.exec("BEGIN");
  if (db.prepare("PRAGMA user_version").get()!.user_version !== migrations.length) {
    throw new Error("Use the matching version of Hearth or start Hearth once to update this database before exporting.");
  }
  const house = db.prepare("SELECT name, currency, timezone FROM house").get();
  if (!house) throw new Error("There's no house in this database.");
  const tables = {
    members: "SELECT id, name, active FROM members ORDER BY id",
    expenses: "SELECT id, description, note, amount, payer_id, date, is_payment FROM expenses ORDER BY id",
    shares: "SELECT expense_id, member_id, amount FROM shares ORDER BY expense_id, member_id",
    payment_items: `SELECT payment_id, expense_id, i.amount FROM payment_items i
      JOIN expenses p ON p.id = i.payment_id ORDER BY payment_id, expense_id`,
    balances: "SELECT member_id, amount FROM balances ORDER BY member_id",
    bills: "SELECT id, description, note, amount, payer_id, day, next_on FROM bills ORDER BY id",
    bill_members: "SELECT bill_id, member_id, amount, percent FROM bill_members ORDER BY bill_id, member_id",
    expense_history: `SELECT id, expense_id, actor, actor_name, at, currency, before_json, after_json, undo_of
      FROM expense_history ORDER BY id`,
    supplies: "SELECT id, name, lasts_days, stocked_on, is_out FROM supplies ORDER BY id",
    chores: "SELECT id, name, schedule, turn_by, starts_on FROM chores ORDER BY id",
    rotation: "SELECT chore_id, position, member_id FROM rotation ORDER BY chore_id, position",
    handovers: "SELECT chore_id, due, member_id FROM handovers ORDER BY chore_id, due",
    completions: "SELECT chore_id, due FROM completions ORDER BY chore_id, due",
  };
  yield `{\n  "house": ${JSON.stringify(house)}`;
  for (const [name, sql] of Object.entries(tables)) {
    yield `,\n  "${name}": [`;
    let separator = "";
    for (const row of db.prepare(sql).iterate()) {
      let record: object = row;
      if (name === "expense_history") {
        const { before_json, after_json, ...change } = row;
        record = { ...change, before: JSON.parse(String(before_json)), after: JSON.parse(String(after_json)) };
      } else if (name === "chores") {
        record = { ...row, schedule: JSON.parse(String(row.schedule)) };
      }
      yield `${separator}\n    ${JSON.stringify(record)}`;
      separator = ",";
    }
    yield "\n  ]";
  }
  db.exec("COMMIT");
  yield "\n}\n";
}

const sidecars = ["-wal", "-shm", "-journal"];

function checkSidecars(path: string) {
  if (sidecars.some((suffix) => lstatSync(path + suffix, { throwIfNoEntry: false }))) {
    throw new Error(`There are still SQLite files beside ${path}. Keep them together and choose a clean destination.`);
  }
}

function replaceHouse(path: string, copy: string) {
  // Under the exclusive house lock, archive the files as-is. Even opening a corrupt
  // database with SQLite can change its journal or leave recovery impossible.
  const present = ["", ...sidecars].filter((suffix) => {
    const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Restore to regular database files, not links.");
    return true;
  });
  if (!present.length) return renameSync(copy, path);

  const rollback = join(mkdtempSync(`${path}.before-restore-`), "house.db");
  const moved: string[] = [];
  try {
    // Keep the old main file in place until the atomic replacement.
    if (present.includes("")) linkSync(path, rollback);
    for (const suffix of present) {
      if (!suffix) continue;
      renameSync(path + suffix, rollback + suffix);
      moved.push(suffix);
    }
    renameSync(copy, path);
  } catch (e) {
    for (const suffix of moved) renameSync(rollback + suffix, path + suffix);
    rmSync(rollback, { force: true });
    throw e;
  }
  console.log(`Previous database files saved under ${dirname(rollback)} (${rollback})`);
}

export async function manageData(path: string, command: "backup" | "restore" | "export", file: string) {
  const restoring = command === "restore";
  if (path === ":memory:" || resolve(path) === resolve(file) || /-(wal|shm|journal)$/i.test(file)
    || (restoring && existsSync(path) && realpathSync(path) === realpathSync(file))) {
    throw new Error("Choose a separate file, not the house database or its SQLite files.");
  }
  const destination = restoring ? path : file;
  if (!restoring && existsSync(file)) throw new Error(`Won't overwrite ${file}. Choose a new file.`);
  const lock = lockHouse(path, restoring);
  let folder: string | undefined;
  try {
    folder = mkdtempSync(join(dirname(destination), ".hearth-"));
    const copy = join(folder, "copy");
    const source = new DatabaseSync(restoring ? file : path, { readOnly: true });
    try {
      if (command === "export") await pipeline(exportHouse(source), createWriteStream(copy, { mode: 0o600 }));
      else await backup(source, copy);
    } finally {
      source.close();
    }
    if (command !== "export") {
      chmodSync(copy, 0o600);
      const version = checkCopy(copy);
      if (restoring) {
        const restored = new Db(copy);
        try {
          // A sign-in, invitation or notification destination may have been revoked since the backup.
          restored.tx(() => {
            restored.run("DELETE FROM sessions");
            restored.run("DELETE FROM invites");
            restored.run("DELETE FROM alerts");
            restored.run("UPDATE members SET ntfy_topic = NULL, reminded_on = NULL WHERE ntfy_topic IS NOT NULL OR reminded_on IS NOT NULL");
          });
        } finally {
          restored.close();
        }
        if (version < migrations.length) checkCopy(copy);
      }
      checkSidecars(copy);
    }
    if (restoring) replaceHouse(path, copy);
    else {
      checkSidecars(file);
      linkSync(copy, file);
    }
    console.log(`${restoring ? "Restored" : "Saved"} ${destination}`);
  } finally {
    lock.close();
    if (folder) rmSync(folder, { recursive: true, force: true });
  }
}
