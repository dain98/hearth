import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { historyMigration } from "./history.ts";

// Preserve existing ids and child rows while switching these tables to never reuse an id.
// Each change also assigns a fresh revision, even when undo restores a deleted expense.
const revisions = `
  ALTER TABLE house ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
  ${Object.entries({
    chores: "name TEXT NOT NULL, schedule TEXT NOT NULL, turn_by TEXT NOT NULL, starts_on TEXT NOT NULL",
    expenses: `description TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0), payer_id INTEGER NOT NULL REFERENCES members,
      date TEXT NOT NULL, is_payment INTEGER NOT NULL DEFAULT 0, entry INTEGER NOT NULL, note TEXT NOT NULL DEFAULT ''`,
    bills: `description TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0), payer_id INTEGER NOT NULL REFERENCES members,
      day INTEGER NOT NULL, next_on TEXT NOT NULL, note TEXT NOT NULL DEFAULT ''`,
    supplies: "name TEXT NOT NULL, lasts_days INTEGER NOT NULL, stocked_on TEXT NOT NULL, is_out INTEGER NOT NULL DEFAULT 0",
  }).map(([table, columns]) => `
    CREATE TABLE new_${table} (id INTEGER PRIMARY KEY AUTOINCREMENT, ${columns}, revision INTEGER NOT NULL DEFAULT 0) STRICT;
    INSERT INTO new_${table} SELECT *, 1 FROM ${table};
    DROP TABLE ${table};
    ALTER TABLE new_${table} RENAME TO ${table};
    ${["INSERT", "UPDATE"].map((event) => `
      CREATE TRIGGER ${table}_${event} AFTER ${event} ON ${table} ${event === "UPDATE" ? "WHEN NEW.revision = OLD.revision" : ""} BEGIN
        UPDATE house SET version = version + 1;
        UPDATE ${table} SET revision = (SELECT version FROM house) WHERE id = NEW.id;
      END;`).join("")}
    CREATE TRIGGER ${table}_delete AFTER DELETE ON ${table} BEGIN
      UPDATE house SET version = version + 1;
    END;
  `).join("")}
  -- A handover or a changed bill split is also an edit to its parent.
  ${["handovers", "completions", "bill_members"].flatMap((table) => {
    const bill = table === "bill_members";
    return ["INSERT", "DELETE"].map((event) => `
      CREATE TRIGGER ${table}_${event} AFTER ${event} ON ${table} BEGIN
        UPDATE house SET version = version + 1;
        UPDATE ${bill ? "bills" : "chores"} SET revision = (SELECT version FROM house)
          WHERE id = ${event === "INSERT" ? "NEW" : "OLD"}.${bill ? "bill_id" : "chore_id"};
      END;`);
  }).join("")}
  CREATE INDEX expenses_by_date ON expenses(date, id);
  CREATE INDEX payments_by_entry ON expenses(entry) WHERE is_payment;
  CREATE INDEX bills_due ON bills(next_on);
  CREATE INDEX completions_by_due ON completions(due);
  CREATE INDEX handovers_by_due ON handovers(due);
  CREATE TRIGGER house_settings AFTER UPDATE OF name, currency, timezone, reminder_hour, vision_url, vision_model, vision_key ON house BEGIN
    UPDATE house SET version = version + 1;
  END;
  ${["members", "notes"].flatMap((table) => ["INSERT", "UPDATE", "DELETE"].map((event) => `
    CREATE TRIGGER ${table}_${event} AFTER ${event}${table === "members" && event === "UPDATE" ? " OF name, color, active, avatar, ntfy_topic, paypal, venmo, zelle" : ""} ON ${table} BEGIN
      UPDATE house SET version = version + 1;
    END;`)).join("")}
  CREATE TABLE operations (
    member_id INTEGER NOT NULL REFERENCES members, key TEXT NOT NULL, fingerprint TEXT NOT NULL,
    PRIMARY KEY (member_id, key)
  ) STRICT;

  -- Keep the running totals in the same transaction as the ledger, including edits, cascades and undo.
  CREATE TABLE balances (member_id INTEGER PRIMARY KEY REFERENCES members, amount INTEGER NOT NULL) STRICT;
  INSERT INTO balances SELECT member_id, SUM(delta) FROM (
    SELECT payer_id AS member_id, amount AS delta FROM expenses UNION ALL SELECT member_id, -amount FROM shares
  ) GROUP BY member_id;
  ${[["expenses", "payer_id", ""], ["shares", "member_id", "-"]].map(([table, member, sign]) => `
    CREATE TRIGGER ${table}_credit AFTER INSERT ON ${table} BEGIN
      INSERT INTO balances VALUES (NEW.${member}, ${sign}NEW.amount)
      ON CONFLICT(member_id) DO UPDATE SET amount = amount + excluded.amount;
    END;
    CREATE TRIGGER ${table}_debit AFTER DELETE ON ${table} BEGIN
      UPDATE balances SET amount = amount - (${sign}OLD.amount) WHERE member_id = OLD.${member};
    END;`).join("")}
  CREATE TRIGGER expense_correction AFTER UPDATE OF amount, payer_id ON expenses BEGIN
    UPDATE balances SET amount = amount - OLD.amount WHERE member_id = OLD.payer_id;
    INSERT INTO balances VALUES (NEW.payer_id, NEW.amount)
    ON CONFLICT(member_id) DO UPDATE SET amount = amount + excluded.amount;
  END;
`;

// Append to this list to change the schema; user_version records how many have run.
export const migrations = [
  `
  CREATE TABLE house (
    id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL, currency TEXT NOT NULL,
    timezone TEXT NOT NULL, reminder_hour INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE members (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, color TEXT NOT NULL, password_hash TEXT NOT NULL,
    is_host INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1, ntfy_topic TEXT, reminded_on TEXT
  ) STRICT;
  CREATE UNIQUE INDEX active_names ON members(name) WHERE active;
  CREATE UNIQUE INDEX active_colors ON members(color) WHERE active;
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY, member_id INTEGER NOT NULL REFERENCES members, expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE invites (
    token_hash TEXT PRIMARY KEY, member_id INTEGER REFERENCES members, expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE chores (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, every_weeks INTEGER NOT NULL, due_weekday INTEGER NOT NULL,
    anchor_week INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE rotation (
    chore_id INTEGER NOT NULL REFERENCES chores ON DELETE CASCADE, position INTEGER NOT NULL,
    member_id INTEGER NOT NULL REFERENCES members, PRIMARY KEY (chore_id, position)
  ) STRICT;
  CREATE TABLE handovers (
    chore_id INTEGER NOT NULL REFERENCES chores ON DELETE CASCADE, week INTEGER NOT NULL,
    member_id INTEGER NOT NULL REFERENCES members, PRIMARY KEY (chore_id, week)
  ) STRICT;
  CREATE TABLE completions (
    chore_id INTEGER NOT NULL REFERENCES chores ON DELETE CASCADE, week INTEGER NOT NULL,
    PRIMARY KEY (chore_id, week)
  ) STRICT;
  CREATE TABLE expenses (
    id INTEGER PRIMARY KEY, description TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0),
    payer_id INTEGER NOT NULL REFERENCES members, date TEXT NOT NULL, is_payment INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX expenses_by_date ON expenses(date);
  CREATE TABLE shares (
    expense_id INTEGER NOT NULL REFERENCES expenses ON DELETE CASCADE,
    member_id INTEGER NOT NULL REFERENCES members, amount INTEGER NOT NULL, PRIMARY KEY (expense_id, member_id)
  ) STRICT;
  CREATE TABLE bills (
    id INTEGER PRIMARY KEY, description TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0),
    payer_id INTEGER NOT NULL REFERENCES members, day INTEGER NOT NULL, next_on TEXT NOT NULL
  ) STRICT;
  CREATE TABLE bill_members (
    bill_id INTEGER NOT NULL REFERENCES bills ON DELETE CASCADE, member_id INTEGER NOT NULL REFERENCES members,
    PRIMARY KEY (bill_id, member_id)
  ) STRICT;
  CREATE TABLE supplies (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, lasts_days INTEGER NOT NULL, stocked_on TEXT NOT NULL,
    is_out INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  `,
  `
  ALTER TABLE chores ADD COLUMN schedule TEXT NOT NULL DEFAULT '';
  ALTER TABLE chores ADD COLUMN turn_by TEXT NOT NULL DEFAULT 'time';
  ALTER TABLE chores ADD COLUMN starts_on TEXT NOT NULL DEFAULT '';
  UPDATE chores SET schedule = json_object('kind', 'week', 'every', every_weeks, 'days', json_array(due_weekday)),
    starts_on = date('1970-01-01', (anchor_week * 7 - 3) || ' days');

  CREATE TABLE new_handovers (
    chore_id INTEGER NOT NULL REFERENCES chores ON DELETE CASCADE, due TEXT NOT NULL,
    member_id INTEGER NOT NULL REFERENCES members, PRIMARY KEY (chore_id, due)
  ) STRICT;
  INSERT INTO new_handovers SELECT h.chore_id, date('1970-01-01', (h.week * 7 - 3 + c.due_weekday) || ' days'), h.member_id
    FROM handovers h JOIN chores c ON c.id = h.chore_id;
  DROP TABLE handovers;
  ALTER TABLE new_handovers RENAME TO handovers;
  CREATE TABLE new_completions (
    chore_id INTEGER NOT NULL REFERENCES chores ON DELETE CASCADE, due TEXT NOT NULL, PRIMARY KEY (chore_id, due)
  ) STRICT;
  INSERT INTO new_completions SELECT d.chore_id, date('1970-01-01', (d.week * 7 - 3 + c.due_weekday) || ' days')
    FROM completions d JOIN chores c ON c.id = d.chore_id;
  DROP TABLE completions;
  ALTER TABLE new_completions RENAME TO completions;
  ALTER TABLE chores DROP COLUMN every_weeks;
  ALTER TABLE chores DROP COLUMN due_weekday;
  ALTER TABLE chores DROP COLUMN anchor_week;

  UPDATE members SET color = CASE color
    WHEN 'red' THEN '#f3776f' WHEN 'sky' THEN '#7dbbf2' WHEN 'mustard' THEN '#edbd45' WHEN 'green' THEN '#64c08f'
    WHEN 'pink' THEN '#f19cc3' WHEN 'orange' THEN '#f0954f' WHEN 'lilac' THEN '#b9a3f3' ELSE '#eef0f8' END;
  ALTER TABLE members ADD COLUMN paypal TEXT;
  ALTER TABLE members ADD COLUMN venmo TEXT;
  ALTER TABLE members ADD COLUMN zelle TEXT;

  CREATE TABLE receipts (
    expense_id INTEGER PRIMARY KEY REFERENCES expenses ON DELETE CASCADE, jpeg BLOB NOT NULL
  ) STRICT;
  `,
  "ALTER TABLE members ADD COLUMN avatar TEXT",
  `
  ALTER TABLE house ADD COLUMN vision_url TEXT;
  ALTER TABLE house ADD COLUMN vision_model TEXT;
  ALTER TABLE house ADD COLUMN vision_key TEXT;
  `,
  // Ids can be reused after a deletion. The ledger only counts up, so it can say what a screen had seen.
  `
  ALTER TABLE house ADD COLUMN ledger INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE expenses ADD COLUMN entry INTEGER NOT NULL DEFAULT 0;
  UPDATE expenses SET entry = id;
  UPDATE house SET ledger = (SELECT COALESCE(MAX(id), 0) FROM expenses);
  `,
  // A bill's members have an amount, a percent (in hundredths), or neither when it's split equally.
  "ALTER TABLE bill_members ADD COLUMN amount INTEGER",
  "ALTER TABLE bill_members ADD COLUMN percent INTEGER",
  // An id is never used twice, so an old copy of a deleted note can't overwrite a newer one.
  `CREATE TABLE notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL,
    edited_by INTEGER NOT NULL REFERENCES members(id), edited_on TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1
  )`,
  "ALTER TABLE expenses ADD COLUMN note TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE bills ADD COLUMN note TEXT NOT NULL DEFAULT ''",
  // One per signed-in device, so signing out or changing the password ends its notifications too.
  `
  ALTER TABLE house ADD COLUMN push_key TEXT;
  CREATE TABLE push_subscriptions (
    token_hash TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE, endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL, auth TEXT NOT NULL
  ) STRICT;
  `,
  revisions,
  historyMigration,
  "CREATE INDEX payments_by_payer ON expenses(payer_id, amount) WHERE is_payment",
  // Keep links through deletion and undo. Expense ids are never reused; only live payments count.
  `
  CREATE TABLE payment_items (
    payment_id INTEGER NOT NULL, expense_id INTEGER NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0),
    PRIMARY KEY (expense_id, payment_id)
  ) STRICT;
  CREATE INDEX items_by_payment ON payment_items(payment_id, expense_id);
  CREATE INDEX shares_by_member ON shares(member_id, expense_id);
  `,
  `
  ALTER TABLE members ADD COLUMN notifications TEXT NOT NULL DEFAULT '{}';
  CREATE TRIGGER notification_settings AFTER UPDATE OF notifications ON members BEGIN
    UPDATE house SET version = version + 1;
  END;
  CREATE TABLE alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, member_id INTEGER NOT NULL REFERENCES members,
    created_at INTEGER NOT NULL, kind TEXT NOT NULL, message TEXT NOT NULL
  ) STRICT;
  CREATE INDEX alerts_by_member ON alerts(member_id, id);
  CREATE INDEX alerts_by_time ON alerts(created_at);
  CREATE TABLE deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT, alert_id INTEGER NOT NULL REFERENCES alerts ON DELETE CASCADE,
    endpoint TEXT REFERENCES push_subscriptions(endpoint) ON DELETE CASCADE,
    retry_at INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX deliveries_by_alert ON deliveries(alert_id);
  CREATE INDEX deliveries_by_endpoint ON deliveries(endpoint);
  CREATE TRIGGER changed_topic AFTER UPDATE OF ntfy_topic ON members WHEN OLD.ntfy_topic IS NOT NEW.ntfy_topic BEGIN
    DELETE FROM deliveries WHERE endpoint IS NULL AND alert_id IN (SELECT id FROM alerts WHERE member_id = NEW.id);
  END;
  `,
];

// The lock belongs to the path rather than to the database being replaced.
// Every file-backed Hearth connection holds a shared lock until it closes.
export function lockHouse(path: string, restoring: boolean) {
  mkdirSync(dirname(path), { recursive: true });
  const lock = new DatabaseSync(`${path}.lock`);
  try {
    lock.exec(restoring ? "BEGIN EXCLUSIVE" : "BEGIN; SELECT 1 FROM sqlite_schema");
    return lock;
  } catch (e) {
    lock.close();
    throw new Error("Stop Hearth and any other house commands before restoring.", { cause: e });
  }
}

export class Db {
  readonly #db: DatabaseSync;
  readonly #lock?: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:") this.#lock = lockHouse(path, false);
    let connection: DatabaseSync | undefined;
    try {
      connection = new DatabaseSync(path);
      this.#db = connection;
      this.#migrate();
    } catch (e) {
      connection?.close();
      this.#lock?.close();
      throw e;
    }
  }
  #migrate() {
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000");
    const { user_version } = this.get<{ user_version: number }>("PRAGMA user_version")!;
    for (let v = user_version; v < migrations.length; v++) {
      const rebuilding = migrations[v] === revisions;
      if (rebuilding) this.#db.exec("PRAGMA foreign_keys = OFF");
      try {
        this.tx(() => {
          this.#db.exec(`${migrations[v]}; PRAGMA user_version = ${v + 1}`);
          if (rebuilding && this.get("PRAGMA foreign_key_check")) throw new Error("A household record lost its parent during migration.");
        });
      } finally {
        if (rebuilding) this.#db.exec("PRAGMA foreign_keys = ON");
      }
    }
  }
  close() {
    this.#db.close();
    this.#lock?.close();
  }
  get<T>(sql: string, ...args: SQLInputValue[]) {
    return this.#db.prepare(sql).get(...args) as T | undefined;
  }
  all<T>(sql: string, ...args: SQLInputValue[]) {
    return this.#db.prepare(sql).all(...args) as T[];
  }
  iterate<T>(sql: string, ...args: SQLInputValue[]) {
    return this.#db.prepare(sql).iterate(...args) as Iterable<T>;
  }
  /** Returns how many rows changed and the last inserted id. */
  run(sql: string, ...args: SQLInputValue[]) {
    const r = this.#db.prepare(sql).run(...args);
    return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
  }
  tx<T>(fn: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.#db.exec("COMMIT");
      return result;
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }
}
