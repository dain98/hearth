import type { House } from "../shared/types.ts";

const KEY = "house";
const SIGN_OUTS = "sign-outs";
// The address changes with each build. Earlier builds also kept private payment and reminder details.
const VERSION = import.meta.url;
// At most 1 MiB of UTF-16. Never leave an older, smaller house behind when the new one won't fit.
const MAX_CHARS = 512 * 1024;
let localGeneration = 0;
let channel: BroadcastChannel | undefined;

/** Changes on sign-out and on sign-in, even if the same person signs straight back in. */
export function signOuts() {
  try { return Math.max(localGeneration, Number(localStorage.getItem(SIGN_OUTS)) || 0); } catch { return localGeneration; }
}

export function watchSession(changed: () => void) {
  const storage = (e: StorageEvent) => { if (e.key === SIGN_OUTS || e.key === null) changed(); };
  // When storage is full or blocked, the other tabs still need to drop their open forms.
  try { channel = new BroadcastChannel("hearth-session"); } catch { /* Not available in every browser. */ }
  channel?.addEventListener("message", (e: MessageEvent<number>) => {
    if (e.data > localGeneration) {
      localGeneration = e.data;
      changed();
    }
  });
  addEventListener("storage", storage);
  addEventListener("pageshow", changed);
  addEventListener("hearth-session", changed);
  return () => {
    removeEventListener("storage", storage);
    removeEventListener("pageshow", changed);
    removeEventListener("hearth-session", changed);
    channel?.close();
    channel = undefined;
  };
}

function clear() {
  try { localStorage.removeItem(KEY); } catch { /* Storage is turned off. */ }
}

export function forget() {
  clear();
  localGeneration = Math.max(Date.now(), signOuts() + 1);
  try { localStorage.setItem(SIGN_OUTS, String(localGeneration)); } catch { /* Storage is turned off. */ }
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is same-origin and has no targetOrigin argument.
  channel?.postMessage(localGeneration);
  // The browser only sends storage events to the other tabs.
  dispatchEvent(new Event("hearth-session"));
}

export function saved(): House | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    if (raw.length <= MAX_CHARS) {
      const last = JSON.parse(raw) as { version: string; generation: number; house: House };
      if (last.version === VERSION && last.generation === signOuts()) return last.house;
    }
  } catch { /* Unreadable, or storage is turned off. */ }
  clear();
  return null;
}

export function save(house: House, generation: number) {
  if (signOuts() !== generation) return;
  const last = saved();
  if (last && last.me.id !== house.me.id) return forget();
  if (last && (last.version > house.version || (last.version === house.version && last.today >= house.today))) return;
  const me = { id: house.me.id, ntfyTopic: null, notifications: house.me.notifications };
  const members = house.members.map((m) => ({ ...m, paypal: null, venmo: null, zelle: null }));
  const raw = JSON.stringify({ version: VERSION, generation, house: { ...house, me, members, ntfyServer: "" } });
  if (signOuts() !== generation) return;
  if (raw.length <= MAX_CHARS) {
    try { localStorage.setItem(KEY, raw); return; } catch { /* Full or turned off. */ }
  }
  clear();
}
