import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Db } from "./db.ts";

const derive = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;
const DAY = 86_400_000;
export const SESSION_DAYS = 180;

const newToken = () => randomBytes(24).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString("base64")}:${(await derive(password, salt, 32)).toString("base64")}`;
}

export async function checkPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":").map((s) => Buffer.from(s, "base64")) as [Buffer, Buffer];
  return timingSafeEqual(await derive(password, salt, 32), hash);
}

export function createSession(db: Db, memberId: number, now: number) {
  const token = newToken();
  db.run("DELETE FROM sessions WHERE expires_at < ?", now);
  db.run("INSERT INTO sessions VALUES (?, ?, ?)", hashToken(token), memberId, now + SESSION_DAYS * DAY);
  return token;
}

/** A single-use link, valid for a week. With a member id it resets that password. */
export function createInvite(db: Db, memberId: number | null, now: number) {
  const token = newToken();
  db.run("DELETE FROM invites WHERE expires_at < ? OR member_id = ?", now, memberId);
  db.run("INSERT INTO invites VALUES (?, ?, ?)", hashToken(token), memberId, now + 7 * DAY);
  return `/join/${token}`;
}
