import type { House } from "../shared/types.ts";

// The last version of the house, to show when Hearth can't be reached. Signing out removes it.
const KEY = "house";
// Goes up with every sign-out, in any tab. A reply that was asked for before one must not bring the house back.
const SIGN_OUTS = "sign-outs";
// Another version of Hearth may expect a different shape. This file's address changes with every build.
const VERSION = import.meta.url;

export function signOuts() {
  try { return Number(localStorage.getItem(SIGN_OUTS)); } catch { return 0; }
}

/** Keeps the house, unless someone has signed out since `asked`, when it was asked for. */
export function save(house: House, asked: number) {
  if (signOuts() !== asked) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ version: VERSION, house }));
  } catch {
    // Storage can be full or turned off. An old copy would be worse than none.
    try { localStorage.removeItem(KEY); } catch { /* It's turned off. */ }
  }
}

export function forget() {
  try {
    localStorage.setItem(SIGN_OUTS, String(signOuts() + 1));
  } catch { /* Full or turned off. Removing still works when it's full. */ }
  try { localStorage.removeItem(KEY); } catch { /* It's turned off. */ }
}

export function saved(): House | null {
  try {
    const last = JSON.parse(localStorage.getItem(KEY) ?? "null") as { version: string; house: House } | null;
    return last?.version === VERSION ? last.house : null;
  } catch {
    return null;
  }
}
