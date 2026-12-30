import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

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
];

export class Db {
  readonly #db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000");
    const { user_version } = this.get<{ user_version: number }>("PRAGMA user_version")!;
    for (let v = user_version; v < migrations.length; v++) {
      this.tx(() => this.#db.exec(`${migrations[v]}; PRAGMA user_version = ${v + 1}`));
    }
  }
  get<T>(sql: string, ...args: SQLInputValue[]) {
    return this.#db.prepare(sql).get(...args) as T | undefined;
  }
  all<T>(sql: string, ...args: SQLInputValue[]) {
    return this.#db.prepare(sql).all(...args) as T[];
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
