import { createContext, useContext, useState, type FormEvent } from "react";
import type { House } from "../shared/types.ts";

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    // Changes wait as long as it takes, because giving up wouldn't say whether they were saved.
    signal: method === "GET" ? AbortSignal.timeout(15_000) : undefined,
  }).catch(() => {
    throw new ApiError(0, "Can't reach Hearth. Check your connection and try again.");
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `The server answered with an error (${res.status}).`);
  return data as T;
}

type HouseContext = { house: House; /** Sends a change and shows the house as it is afterwards. */ act: (method: string, path: string, body?: unknown) => Promise<void> };
export const HouseContext = createContext<HouseContext | null>(null);
export const useHouse = () => useContext(HouseContext)!;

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
