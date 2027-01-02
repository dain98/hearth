import { expect, type Page } from "@playwright/test";
import type { House } from "../../src/shared/types.ts";
import { fillHouse, test } from "./hearth.ts";

test("history restores an edited expense and its original receipt, even after a later deletion", async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const { request } = context;
  await fillHouse(request);
  const house: House = await (await request.get("/api/house")).json();
  const receipt = await page.evaluate(() => document.createElement("canvas").toDataURL("image/jpeg").split(",")[1]!);
  const res = await request.post("/api/expenses", {
    headers: { "Idempotency-Key": "sandwiches", "X-Hearth-Member": String(house.me.id) },
    data: {
      description: "Sandwiches", note: "Two lunches", amount: 1267, payerId: 2, date: house.today, receipt,
      split: { exactly: [{ memberId: 1, amount: 1000 }, { memberId: 3, amount: 267 }] },
    },
  });
  await expect(res).toBeOK();
  const original = ((await res.json()) as House).expenses[0]!;
  await page.goto("/money");
  const sandwiches = page.getByRole("main").getByRole("button", { name: /Sandwiches.*Allen paid/ });
  await sandwiches.click();
  const edit = page.getByRole("dialog", { name: "Edit expense" });
  await edit.getByLabel("What was it for?").fill("Lunch");
  await edit.getByRole("button", { name: "Remove photo" }).click();
  await edit.getByRole("button", { name: "Save expense" }).click();
  await expect(edit).toBeHidden();

  const history = page.getByRole("button", { name: "History", exact: true });
  await history.click();
  await page.getByRole("button", { name: /Dain edited Lunch/ }).click();
  const change = page.getByRole("dialog", { name: "Dain edited Lunch" });
  await expect(change).toContainText("Sandwiches");
  await expect(change).toContainText("Allen paid $12.67");
  await expect(change.getByRole("list", { name: "Shares before" }).getByRole("listitem")).toHaveText([/Dain.*\$10\.00/, /Noah.*\$2\.67/]);
  const link = await change.getByRole("link", { name: "Open receipt (before)" }).getAttribute("href");
  expect((await (await request.get(link!)).body()).toString("base64")).toBe(receipt);
  await change.getByRole("button", { name: "Undo edit" }).click();
  await expect(sandwiches).toContainText("Two lunches");

  await sandwiches.click();
  await expect(edit.getByRole("img", { name: "Receipt" })).toBeVisible();
  const remove = edit.getByRole("button", { name: "Delete expense" });
  await remove.click();
  await remove.click();
  await expect(edit).toBeHidden();
  await expect(sandwiches).toBeHidden();
  await history.click();
  await page.getByRole("button", { name: /Dain deleted Sandwiches/ }).click();
  await page.getByRole("button", { name: "Undo deletion" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(sandwiches).toBeVisible();
  const restored: House = await (await request.get("/api/house")).json();
  expect(restored.expenses[0]!.revision).toBeGreaterThan(original.revision);
  expect(restored.expenses[0]).toEqual({ ...original, revision: restored.expenses[0]!.revision });
  expect((await (await request.get(`/api/expenses/${original.id}/receipt`)).body()).toString("base64")).toBe(receipt);
  await history.click();
  await expect(page.getByRole("button", { name: /Dain restored Sandwiches/ })).toBeVisible();
  await page.getByRole("button", { name: /Dain edited Lunch/ }).click();
  await expect(change).toBeVisible();
  await expect(change.getByRole("button", { name: "Undo edit" })).toHaveCount(0);
});

test("notes can be added, edited and deleted from the spending history", async ({ page, context }) => {
  await fillHouse(context.request);
  await page.goto("/money");
  const history = page.getByRole("button", { name: "History", exact: true });
  await history.click();
  await page.getByRole("button", { name: /Dain added Weekly shop/ }).click();
  const added = page.getByRole("dialog", { name: "Dain added Weekly shop" });
  await added.getByRole("button", { name: "Add note" }).click();
  await added.getByLabel("Note").fill("Split three ways");
  await added.getByRole("button", { name: "Save note" }).click();
  await expect(added).toBeHidden();
  const edited = page.getByRole("button", { name: /Dain edited Weekly shop/ });
  await expect(edited).toBeVisible();

  await edited.click();
  let change = page.getByRole("dialog", { name: "Dain edited Weekly shop" });
  await expect(change).toContainText("Split three ways");
  await change.getByRole("button", { name: "Edit note" }).click();
  await change.getByLabel("Note").fill("Split for the shop");
  await change.getByRole("button", { name: "Save note" }).click();
  await expect(change).toBeHidden();

  await page.getByRole("button", { name: /Dain edited Weekly shop/ }).first().click();
  change = page.getByRole("dialog", { name: "Dain edited Weekly shop" });
  await expect(change).toContainText("Split for the shop");
  await change.getByRole("button", { name: "Delete note" }).click();
  await change.getByRole("button", { name: "Delete note" }).click();
  await expect(change).toBeHidden();

  await page.getByRole("button", { name: /Dain edited Weekly shop/ }).first().click();
  change = page.getByRole("dialog", { name: "Dain edited Weekly shop" });
  await expect(change.getByRole("button", { name: "Add note" })).toBeVisible();
  await expect(change).toContainText("Split for the shop");
  const house: House = await (await context.request.get("/api/house")).json();
  expect(house.expenses.find((e) => e.description === "Weekly shop")!.note).toBe("");
});

async function openShopNote(page: Page) {
  await fillHouse(page.request);
  await page.goto("/money");
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("button", { name: /Dain added Weekly shop/ }).click();
  await page.getByRole("button", { name: "Add note" }).click();
  await page.getByLabel("Note").fill("My draft");
}

// Hold a real response inside the page, including when a service worker controls it.
async function holdReply(page: Page, suffix: string) {
  await page.evaluate((suffix) => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      if (!String(args[0]).endsWith(suffix)) return original(...args);
      window.fetch = original;
      const response = await original(...args);
      const release = Promise.withResolvers<void>();
      addEventListener("release", () => release.resolve(), { once: true });
      Object.assign(window, { held: true });
      await release.promise;
      return response;
    };
  }, suffix);
}

async function releaseReply(page: Page) {
  await page.evaluate(() => {
    Reflect.deleteProperty(window, "held");
    dispatchEvent(new Event("release"));
  });
}

test("retry after a failed note refresh shows the saved change, not an older page", async ({ page, context }) => {
  await openShopNote(page);
  await holdReply(page, "/note");
  await page.getByRole("button", { name: "Save note" }).click();
  await page.waitForFunction(() => "held" in window);
  await context.setOffline(true);
  await releaseReply(page);
  const retry = page.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByRole("button", { name: /Dain added Weekly shop/ })).toHaveCount(0);
  await retry.click();
  await page.getByRole("button", { name: /Dain edited Weekly shop/ }).click();
  await expect(page.getByRole("dialog", { name: "Dain edited Weekly shop" })).toContainText("My draft");
});

test("a delayed save refreshes history without closing a newly opened draft", async ({ page }) => {
  await fillHouse(page.request);
  const house: House = await (await page.request.get("/api/house")).json();
  await expect(await page.request.post("/api/expenses", {
    headers: { "Idempotency-Key": "lunch" },
    data: { description: "Lunch", amount: 1200, date: house.today, payerId: 2, split: { equally: [1, 2] } },
  })).toBeOK();
  await page.goto("/money");
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("button", { name: /Dain added Lunch/ }).click();
  const lunch = page.getByRole("dialog", { name: "Dain added Lunch" });
  await lunch.getByRole("button", { name: "Add note" }).click();
  await lunch.getByLabel("Note").fill("Receipt in bag");
  await holdReply(page, "/note");
  await lunch.getByRole("button", { name: "Save note" }).click();
  await page.waitForFunction(() => "held" in window);
  await lunch.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: /Dain added Weekly shop/ }).click();
  await page.getByRole("button", { name: "Add note" }).click();
  await page.getByLabel("Note").fill("Do not lose this");
  await releaseReply(page);
  await expect(page.getByText(/Dain edited Lunch/)).toBeAttached();
  await expect(page.getByLabel("Note")).toHaveValue("Do not lose this");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByRole("button", { name: /Dain edited Weekly shop/ })).toBeVisible();
});

test("saving and undoing a note cannot run at the same time in either order", async ({ page }) => {
  await openShopNote(page);
  await page.getByRole("button", { name: "Save note" }).click();
  const edited = page.getByRole("button", { name: /Dain edited Weekly shop/ }).first();
  for (const undoFirst of [false, true]) {
    await edited.click();
    await page.getByRole("button", { name: "Edit note" }).click();
    await page.getByLabel("Note").fill(undoFirst ? "Unsubmitted" : "Updated");
    const save = page.getByRole("button", { name: "Save note" });
    const undo = page.getByRole("button", { name: "Undo edit" });
    await holdReply(page, undoFirst ? "/undo" : "/note");
    await (undoFirst ? undo : save).click();
    await page.waitForFunction(() => "held" in window);
    await expect(save).toBeDisabled();
    await expect(undo).toBeDisabled();
    await releaseReply(page);
    await expect(save).toBeHidden();
  }
  await expect(page.getByRole("button", { name: /Weekly shop.*My draft/ })).toBeVisible();
});

test("a conflicting note preserves the draft and reopening history details uses the current revision", async ({ page }) => {
  await openShopNote(page);
  const house: House = await (await page.request.get("/api/house")).json();
  const shop = house.expenses[0]!;
  await expect(await page.request.put(`/api/expenses/${shop.id}/note`, {
    headers: { "If-Match": `"${shop.revision}"` }, data: { note: "Saved elsewhere" },
  })).toBeOK();
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByRole("alert")).toContainText("changed while you had it open");
  await expect(page.getByLabel("Note")).toHaveValue("My draft");
  await page.getByRole("dialog", { name: "Dain added Weekly shop" }).getByRole("button", { name: "Close" }).click();
  const edited = page.getByRole("button", { name: /Dain edited Weekly shop/ });
  await edited.click();
  await page.getByRole("button", { name: "Edit note" }).click();
  await expect(page.getByLabel("Note")).toHaveValue("Saved elsewhere");
  await page.getByLabel("Note").fill("Reconciled");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(edited).toHaveCount(2);
  await edited.first().click();
  await expect(page.getByRole("dialog", { name: "Dain edited Weekly shop" })).toContainText("Reconciled");
});

test("a payment restored in history can't also be recorded from a screen that saw the deletion", async ({ page, context }) => {
  await fillHouse(context.request);
  await page.goto("/money");
  await page.getByRole("button", { name: "Settle up with Noah" }).click();
  await page.getByRole("button", { name: "Mark $21.81 as paid" }).click();
  const payment = page.getByRole("button", { name: /You paid Noah back/ });
  await payment.click();
  const remove = page.getByRole("button", { name: "Delete payment" });
  await remove.click();
  await remove.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(payment).toBeHidden();
  const open: House = await (await context.request.get("/api/house")).json();
  const transfer = open.transfers.find((t) => t.from === open.me.id)!;
  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: /Dain deleted a payment from Dain to Noah/ }).click();
  await page.getByRole("button", { name: "Undo deletion" }).click();
  await expect(payment).toBeVisible();
  const duplicate = await context.request.post("/api/payments", {
    headers: { "Idempotency-Key": "other-screen", "X-Hearth-Member": String(open.me.id) },
    data: { ...transfer, after: open.ledger },
  });
  expect(duplicate.status()).toBe(409);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You're settled up");
});

test("an undo opened before a second edit cannot erase it", async ({ page, context }) => {
  const { request } = context;
  await fillHouse(request);
  const house: House = await (await request.get("/api/house")).json();
  const e = house.expenses[0]!;
  const rename = (description: string, revision: number) => request.put(`/api/expenses/${e.id}`, {
    headers: { "If-Match": `"${revision}"`, "X-Hearth-Member": String(house.me.id) },
    data: { description, amount: e.amount, payerId: e.payerId, date: e.date, split: { exactly: e.shares } },
  });
  const first = await rename("Groceries", e.revision);
  await expect(first).toBeOK();
  await page.goto("/money");
  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: /Dain edited Groceries/ }).click();
  const undo = page.getByRole("button", { name: "Undo edit" });
  await expect(undo).toBeVisible();
  await expect(await rename("Farmers market", ((await first.json()) as House).expenses[0]!.revision)).toBeOK();
  await undo.click();
  await expect(page.getByRole("alert")).toContainText("can't be undone");
  await page.reload();
  await expect(page.getByRole("button", { name: /Farmers market/ })).toBeVisible();
});
