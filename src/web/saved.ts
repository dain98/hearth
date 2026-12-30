import type { House } from "../shared/types.ts";

// The last version of the house, to show when Hearth can't be reached. Signing out removes it.
const KEY = "house";
// Another version of Hearth may expect a different shape. This file's address changes with every build.
const VERSION = import.meta.url;

export function save(house: House | null) {
  try {
    if (house) localStorage.setItem(KEY, JSON.stringify({ version: VERSION, house }));
    else localStorage.removeItem(KEY);
  } catch {
    // Storage can be full or turned off. An old copy would be worse than none.
    try { localStorage.removeItem(KEY); } catch { /* It's turned off. */ }
  }
}

export function saved(): House | null {
  try {
    const last = JSON.parse(localStorage.getItem(KEY) ?? "null") as { version: string; house: House } | null;
    return last?.version === VERSION ? last.house : null;
  } catch {
    return null;
  }
}
