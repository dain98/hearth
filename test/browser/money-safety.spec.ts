import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import type { House } from "../../src/shared/types.ts";
import { fillHouse, test } from "./hearth.ts";

const host = { "X-Hearth-Member": "1" };
const refresh = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

test("a lost response and a retry add only one expense", async ({ page, context }) => {
  await fillHouse(context.request);
  await page.goto("/money");
  await page.getByRole("button", { name: "Add expense" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("What was it for?").fill("Cushions");
  await dialog.getByLabel("Amount (USD)").fill("9");
  // Lose only the reply, after the server has committed the charge.
  await page.evaluate(() => {
    const real = window.fetch;
    window.fetch = async (...args) => {
      const response = await real(...args);
      if (response.ok && response.url.endsWith("/api/expenses")) {
        window.fetch = real;
        throw new TypeError("Connection lost");
      }
      return response;
    };
  });
  const add = dialog.getByRole("button", { name: "Add expense" });
  await add.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await add.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: /Cushions/ })).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You owe $15.81");
});

test("an older same-day page cannot return a deleted expense after a refresh", async ({ page, context }) => {
  const api = context.request;
  await fillHouse(api);
  const house: House = await (await api.get("/api/house")).json();
  const oldest = house.expenses[0]!;
  for (let i = 1; i <= 50; i++) {
    await expect(await api.post("/api/expenses", {
      headers: { ...host, "Idempotency-Key": randomUUID() },
      data: { description: `Shop ${i}`, amount: 300, payerId: 1, date: oldest.date, split: { equally: [1, 2, 3] } },
    })).toBeOK();
  }
  await page.goto("/money");
  const older = page.getByRole("button", { name: "Show older spending" });
  await expect(older).toBeVisible();
  await expect(page.getByRole("button", { name: /Weekly shop/ })).toHaveCount(0);
  await older.click();
  await expect(page.getByRole("button", { name: /Weekly shop/ })).toHaveCount(1);
  await expect(older).toBeHidden();

  await page.reload();
  await page.evaluate(() => {
    const real = window.fetch;
    window.fetch = async (...args) => {
      const result = await real(...args);
      if (result.url.includes("/api/expenses?")) {
        const { promise, resolve } = Promise.withResolvers<void>();
        addEventListener("release", () => resolve(), { once: true });
        Object.assign(window, { held: true });
        await promise;
      }
      return result;
    };
  });
  await older.click();
  await page.waitForFunction(() => "held" in window);
  await expect(await api.delete(`/api/expenses/${oldest.id}`, {
    headers: { ...host, "If-Match": `"${oldest.revision}"` }, data: {},
  })).toBeOK();
  await refresh(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You're owed $100.00");
  await page.evaluate(() => dispatchEvent(new Event("release")));
  await page.getByRole("button", { name: /Shop 50/ }).click();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: /Weekly shop/ })).toHaveCount(0);
  await expect(older).toBeHidden();
});

test("an open expense cannot overwrite or delete a housemate's newer edit", async ({ page, context }) => {
  const api = context.request;
  await fillHouse(api);
  await page.goto("/money");
  await page.getByRole("button", { name: /Weekly shop/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("What was it for?").fill("My edit");
  const house: House = await (await api.get("/api/house")).json();
  const expense = house.expenses[0]!;
  await expect(await api.put(`/api/expenses/${expense.id}`, {
    headers: { ...host, "If-Match": `"${expense.revision}"` },
    data: { description: "Their edit", amount: 900, date: expense.date, payerId: 3, split: { equally: [1, 2, 3] } },
  })).toBeOK();
  await refresh(page);
  await expect(page.getByRole("button", { name: /Their edit/, includeHidden: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Save expense" }).click();
  await expect(dialog.getByRole("alert")).toContainText(/changed/i);
  const remove = dialog.getByRole("button", { name: "Delete expense" });
  await remove.click();
  const deleted = page.waitForResponse((r) => r.request().method() === "DELETE");
  await remove.click();
  expect((await deleted).status()).toBe(409);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: /Their edit/ })).toContainText("$9.00");
});

for (const kind of ["equal", "exact", "percent"] as const) {
  test(`a new housemate cannot silently change an open ${kind} split`, async ({ page, context, request }) => {
    await fillHouse(context.request);
    await page.goto("/money");
    const bill = kind === "percent";
    await page.getByRole("button", { name: bill ? "Add monthly bill" : "Add expense" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(bill ? "Bill" : "What was it for?", { exact: true }).fill("Flowers");
    await dialog.getByLabel("Amount (USD)").fill("12");
    await dialog.getByLabel("How is it split?").selectOption(kind);
    if (kind === "exact") await dialog.getByLabel("Allen (USD)").fill("12");
    if (kind === "percent") await dialog.getByLabel("Allen, percent").fill("60");
    const invite = await context.request.post("/api/invites", { headers: host, data: {} });
    const { path } = await invite.json();
    await expect(await request.post(path.replace("/join", "/api/invites"), {
      data: { name: "Mae", color: "#bef3fb", password: "password1" },
    })).toBeOK();
    const save = dialog.getByRole("button", { name: bill ? "Add bill" : "Add expense" });
    // Also cover a join that the server learns about before the open form does.
    if (kind === "equal") await save.click();
    else await refresh(page);
    await expect(dialog.getByText(/Someone joined or left/)).toBeVisible();
    await expect(dialog.getByText("Between everyone")).toBeHidden();
    await expect(save).toBeDisabled();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("button", { name: /Flowers/ })).toHaveCount(0);
  });
}

async function configureReader(api: APIRequestContext, url: string) {
  const response = await api.put("/api/house/vision", { headers: host, data: { url, model: "reader" } });
  await expect(response).toBeOK();
}

const photo = async (page: Page, total = "12.00") => {
  const png = await page.evaluate((total) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 500, height: 200 });
    const c = canvas.getContext("2d")!;
    c.fillStyle = "white";
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.fillStyle = "black";
    c.font = "30px monospace";
    c.fillText("CORNER STORE", 30, 60);
    c.fillText(`TOTAL     $${total}`, 30, 140);
    return canvas.toDataURL().split(",")[1]!;
  }, total);
  return { name: "shop.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") };
};

for (const phone of [false, true]) {
  test(`the first ${phone ? "phone" : "desktop"} scan can stay entirely on this device`, async ({ page, context }) => {
    if (phone) await page.setViewportSize({ width: 360, height: 740 });
    await fillHouse(context.request);
    await configureReader(context.request, "https://reader.invalid/v1");
    const uploads: string[] = [];
    page.on("request", (req) => {
      if (req.url().endsWith("/api/receipts/read")) uploads.push(req.url());
    });
    await page.goto("/money");
    const dialog = page.getByRole("dialog");
    if (phone) await page.getByRole("button", { name: "Add", exact: true }).click();
    const source = phone ? dialog : page.locator(".page-head");
    await source.locator("input[type=file]").setInputFiles(await photo(page));
    await expect(dialog.getByText("https://reader.invalid", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Add expense" })).toBeDisabled();
    await dialog.getByLabel("Amount (USD)").fill("13");
    await dialog.getByRole("button", { name: "Read on this device only" }).click();
    await expect(dialog.getByRole("status")).toContainText(/total/, { timeout: 20_000 });
    await expect(dialog.getByLabel("Amount (USD)")).toHaveValue("13");
    await dialog.getByLabel("What was it for?").fill("Local scan");
    await dialog.getByRole("button", { name: "Add expense" }).click();
    await expect(page.getByRole("button", { name: /Local scan/ })).toBeVisible();
    const house: House = await (await context.request.get("/api/house")).json();
    expect(house.expenses.find((e) => e.description === "Local scan")?.hasReceipt).toBe(false);
    expect(uploads).toEqual([]);
  });
}

test("a change to JPY can't turn scanned cents into yen", async ({ page, context }) => {
  const api = context.request;
  await expect(await api.post("/api/setup", {
    data: { houseName: "Alder", currency: "USD", timezone: "UTC", name: "Dain", color: "#edbd45", password: "password1" },
  })).toBeOK();
  await page.goto("/money");
  await page.locator(".page-head input[type=file]").setInputFiles(await photo(page, "12.34"));
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Amount (USD)")).toHaveValue("12.34", { timeout: 20_000 });
  await expect(await api.put("/api/house", {
    headers: host, data: { name: "Alder", currency: "JPY", timezone: "UTC", reminderHour: 18 },
  })).toBeOK();
  await refresh(page);
  await expect(dialog.getByRole("alert")).toContainText("USD to JPY");
  await expect(dialog.getByRole("button", { name: "Add expense" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Add expense" }).click();
  await expect(dialog.getByLabel("Amount (JPY)")).toHaveValue("");
  expect((await (await api.get("/api/house")).json()).expenses).toEqual([]);
});

test("reading locally after Remove photo keeps the saved receipt removed", async ({ page, context }) => {
  const api = context.request;
  await fillHouse(api);
  await configureReader(api, "https://reader.invalid/v1");
  const receipt = await page.evaluate(() => document.createElement("canvas").toDataURL("image/jpeg").split(",")[1]!);
  const { today } = await (await api.get("/api/house")).json();
  await expect(await api.post("/api/expenses", {
    headers: { ...host, "Idempotency-Key": randomUUID() },
    data: { description: "Lunch", amount: 1200, payerId: 1, date: today, receipt, split: { equally: [1, 2] } },
  })).toBeOK();
  await page.goto("/money");
  await page.getByRole("button", { name: /Lunch/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Remove photo" }).click();
  await dialog.locator("input[type=file]").setInputFiles(await photo(page));
  await dialog.getByRole("button", { name: "Read on this device only" }).click();
  await expect(dialog.getByRole("status")).toContainText(/total/, { timeout: 20_000 });
  await expect(dialog.getByRole("img", { name: "Receipt" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Save expense" }).click();
  await expect(dialog).toBeHidden();
  const house: House = await (await api.get("/api/house")).json();
  expect(house.expenses.find((e) => e.description === "Lunch")?.hasReceipt).toBe(false);
});

test("a receipt is only sent for reading by the service named at consent", async ({ page, context }) => {
  await fillHouse(context.request);
  const first = "https://first.invalid/v1";
  await configureReader(context.request, first);
  await page.goto("/money");
  await page.getByRole("button", { name: "Add expense" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("input[type=file]").setInputFiles(await photo(page));
  await expect(dialog.getByText("https://first.invalid", { exact: true })).toBeVisible();
  await configureReader(context.request, "https://second.invalid/v1");
  const response = page.waitForResponse("**/api/receipts/read");
  await dialog.getByRole("button", { name: "Send for reading" }).click();
  const result = await response;
  expect(result.request().postDataJSON().provider).toBe(first);
  expect(result.status()).toBe(409);
});
