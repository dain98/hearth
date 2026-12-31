import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as base, type APIRequestContext } from "@playwright/test";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

/** Every test gets the built app to itself, with an empty database. */
export const test = base.extend({
  // oxlint-disable-next-line no-empty-pattern -- Playwright reads the pattern to see what a fixture needs.
  baseURL: async ({}, use) => {
    const folder = mkdtempSync(join(tmpdir(), "hearth-"));
    const port = await freePort();
    const server = spawn(process.execPath, ["dist/server.js"], {
      env: { ...process.env, PORT: String(port), HEARTH_DB: join(folder, "hearth.db"), HEARTH_NTFY_URL: "http://127.0.0.1:1" },
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise<void>((resolve, reject) => {
      server.stdout.on("data", (d) => String(d).includes("listening") && resolve());
      server.on("exit", (code) => reject(new Error(`Hearth stopped with code ${code}. Run npm run build first.`)));
    });
    await use(`http://127.0.0.1:${port}`);
    server.removeAllListeners("exit").kill();
    rmSync(folder, { recursive: true, force: true });
  },
});

const send = async (request: APIRequestContext, method: string, path: string, data: unknown = {}) => {
  const res = await request.fetch(`/api${path}`, { method, data, headers: { "Idempotency-Key": crypto.randomUUID() } });
  if (!res.ok()) throw new Error(`${method} ${path}: ${await res.text()}`);
  return res.json();
};

/** A house of three, signed in as Dain, with something on every page. */
export async function fillHouse(request: APIRequestContext) {
  const password = "password1";
  await send(request, "POST", "/setup", { houseName: "Alder Road", currency: "USD", timezone: "UTC", name: "Dain", color: "#edbd45", password });
  // Joining signs in as the new housemate, who can't invite anyone.
  const links = [await send(request, "POST", "/invites"), await send(request, "POST", "/invites")];
  for (const [i, [name, color]] of [["Allen", "#f3776f"], ["Noah", "#64c08f"]].entries()) {
    await send(request, "POST", links[i].path.replace("/join", "/invites"), { name, color, password });
  }
  await send(request, "PUT", "/me", { color: "#64c08f", ntfyTopic: "", paypal: "NoahP", venmo: "noah-p", zelle: "noah@example.com" });
  await send(request, "POST", "/login", { name: "Dain", password });
  const { today } = await send(request, "GET", "/house");
  // Never today, or the first instalment would change what everyone owes.
  const soon = new Date(Date.parse(today) + 3 * 86_400_000).getUTCDate();
  const week = (days: number[]) => ({ kind: "week", every: 1, days });
  await send(request, "POST", "/chores", { name: "Kitchen", schedule: week([0, 1, 2, 3, 4, 5, 6]), turnBy: "time", rotation: [1, 2, 3] });
  await send(request, "POST", "/chores", { name: "Bins", schedule: week([6]), turnBy: "time", rotation: [1, 2, 3] });
  await send(request, "POST", "/expenses", { description: "Weekly shop", amount: 6543, payerId: 3, date: today, split: { equally: [1, 2, 3] } });
  await send(request, "POST", "/bills", { description: "Rent", note: "Reference: ALDER-14", amount: 240_000, payerId: 1, day: soon, split: { equally: [1, 2, 3] } });
  await send(request, "POST", "/supplies", { name: "Toilet roll", lastsDays: 14 });
  await send(request, "POST", "/notes", { title: "Wi-Fi", body: `Network: Alder\nHelp: https://example.com/${"router".repeat(20)}.` });
}
