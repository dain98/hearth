import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";
import type { Db } from "./db.ts";

/** Where one browser wants its notifications sent, and the keys only it can read them with. */
export type Subscription = { endpoint: string; p256dh: string; auth: string };

/** The push services of Apple, Google, Mozilla and Microsoft. Anything else could point the server at a private address. */
const SERVICES = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;
export const isPushService = (endpoint: string) => {
  const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
  return url?.protocol === "https:" && !url.port && !url.username && SERVICES.test(url.hostname);
};

const b64 = (data: Uint8Array | string) => Buffer.from(data).toString("base64url");
const bytes = (text: string) => Buffer.from(text, "base64url");
const newKeys = () => { const keys = createECDH("prime256v1"); keys.generateKeys(); return keys; };
const derive = (secret: Uint8Array, salt: Uint8Array, info: Uint8Array | string, length: number) => Buffer.from(hkdfSync("sha256", secret, salt, info, length));

/** Encrypts a message so that only the browser can read it, not the push service: RFC 8291. */
export function encrypt(message: string, { p256dh, auth }: Subscription, keys = newKeys(), salt: Uint8Array = randomBytes(16)) {
  const theirs = bytes(p256dh);
  const ours = keys.getPublicKey();
  const secret = derive(keys.computeSecret(theirs), bytes(auth), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, ours]), 32);
  const cipher = createCipheriv("aes-128-gcm", derive(secret, salt, "Content-Encoding: aes128gcm\0", 16), derive(secret, salt, "Content-Encoding: nonce\0", 12));
  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(4096);
  // The 2 marks the last record.
  return Buffer.concat([salt, recordSize, Buffer.of(ours.length), ours, cipher.update(`${message}\x02`), cipher.final(), cipher.getAuthTag()]);
}

/** This house's own key, made the first time it's needed. Subscriptions only work with the key they were made for. */
function houseKeys(db: Db) {
  const keys = createECDH("prime256v1");
  const { push_key } = db.get<{ push_key: string | null }>("SELECT push_key FROM house")!;
  if (push_key) keys.setPrivateKey(bytes(push_key));
  else {
    keys.generateKeys();
    db.run("UPDATE house SET push_key = ?", b64(keys.getPrivateKey()));
  }
  return keys;
}
export const publicKey = (db: Db) => b64(houseKeys(db).getPublicKey());

/** Shows a notification on one device. Forgets the device if it no longer wants them. */
export async function sendPush(db: Db, to: Subscription, message: string, now: Date, post: typeof fetch = fetch) {
  const keys = houseKeys(db);
  const ours = keys.getPublicKey();
  // Node leaves off leading zeros, which this format needs.
  const d = Buffer.concat([Buffer.alloc(32), keys.getPrivateKey()]).subarray(-32);
  const claims = { aud: new URL(to.endpoint).origin, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: "https://github.com/dain98/hearth" };
  const unsigned = `${b64(JSON.stringify({ typ: "JWT", alg: "ES256" }))}.${b64(JSON.stringify(claims))}`;
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: b64(ours.subarray(1, 33)), y: b64(ours.subarray(33)), d: b64(d) } });
  const token = `${unsigned}.${b64(sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" }))}`;
  const res = await post(to.endpoint, {
    method: "POST",
    headers: {
      authorization: `vapid t=${token}, k=${b64(ours)}`, "content-encoding": "aes128gcm", "content-type": "application/octet-stream",
      // If the device is off, it's worth showing until the next day's reminder.
      ttl: "43200", topic: "reminder",
    },
    body: encrypt(message, to),
    signal: AbortSignal.timeout(10_000),
    redirect: "error",
  });
  if (res.status === 404 || res.status === 410) db.run("DELETE FROM push_subscriptions WHERE endpoint = ?", to.endpoint);
  if (!res.ok) throw new Error(`${new URL(to.endpoint).hostname} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

export const devicesOf = (db: Db, memberId: number, now: Date) => db.all<Subscription>(
  "SELECT endpoint, p256dh, auth FROM push_subscriptions JOIN sessions USING (token_hash) WHERE member_id = ? AND expires_at > ?", memberId, now.getTime(),
);
