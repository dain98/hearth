import { createContext, useContext, useState, type FormEvent } from "react";
import type { House } from "../shared/types.ts";

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type Change = { revision?: number; key?: string };
type Options = Change & { member?: number; match?: House };

export async function call<T>(method: string, path: string, body?: unknown, { member, revision, key, match }: Options = {}): Promise<T> {
  const headers = new Headers({ "content-type": "application/json" });
  if (member !== undefined) headers.set("X-Hearth-Member", String(member));
  if (revision !== undefined) headers.set("If-Match", `"${revision}"`);
  if (key) headers.set("Idempotency-Key", key);
  if (match) headers.set("If-None-Match", `"${match.me.id}:${match.version}:${match.today}"`);
  const res = await fetch(`/api${path}`, {
    method,
    headers,
    // Only the in-memory snapshot should satisfy a conditional request, never a browser cache.
    cache: "no-store",
    body: body === undefined ? undefined : JSON.stringify(body),
    // Changes wait as long as it takes, because giving up wouldn't say whether they were saved.
    signal: method === "GET" ? AbortSignal.timeout(15_000) : undefined,
  }).catch(() => {
    throw new ApiError(0, "Can't reach Hearth. Check your connection and try again.");
  });
  if (res.status === 304 && match) return match as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `The server answered with an error (${res.status}).`);
  if (data === null) throw new ApiError(0, "Hearth's reply was cut short. Try again.");
  return data as T;
}

export type MemberRequest = <T>(method: string, path: string, body?: unknown) => Promise<T>;
type HouseContext = {
  house: House;
  fromCache: boolean;
  request: MemberRequest;
  /** Sends a change and shows the house as it is afterwards. */
  act: (method: string, path: string, body?: unknown, options?: Change) => Promise<void>;
};
export const HouseContext = createContext<HouseContext | null>(null);
export const useHouse = () => useContext(HouseContext)!;

/** One key per form. An unsuccessful validation doesn't consume it, and a lost reply mustn't change it. */
export function useOperationKey() {
  const [getKey] = useState(() => {
    let key: string | undefined;
    // getRandomValues also works on plain HTTP on a home network.
    return () => key ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  });
  return getKey;
}

/** Runs one request at a time and keeps its error message for display. */
export function useTask() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const onSubmit = (task: () => Promise<void>) => (e: FormEvent) => {
    e.preventDefault();
    void run(task);
  };
  return { busy, error, run, onSubmit, clearError: () => setError("") };
}
