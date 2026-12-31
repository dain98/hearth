import { expect } from "@playwright/test";
import { fillHouse, test } from "./hearth.ts";

for (const reply of [200, 304, 401]) {
  test(`a late ${reply} on refresh can't undo a newer save`, async ({ context, page }) => {
    await fillHouse(context.request);
    await page.goto("/house");
    await page.getByRole("button", { name: "You and how you get paid" }).click();
    const cookies = await context.cookies();
    if (reply === 401) await context.clearCookies();
    if (reply === 200) await context.request.put("/api/me", { data: { name: "Earlier" } });

    // Hold the real response inside the page, including when a service worker controls it.
    const status = await page.evaluate(async () => {
      const { promise, resolve } = Promise.withResolvers<number>();
      const original = window.fetch;
      window.fetch = async (...args) => {
        const response = await original(...args);
        if (String(args[0]).endsWith("/api/house")) {
          window.fetch = original;
          if (response.status !== 304) {
            const data = await response.json();
            response.json = async () => data;
          }
          const release = Promise.withResolvers<void>();
          addEventListener("release", () => release.resolve(), { once: true });
          resolve(response.status);
          await release.promise;
        }
        return response;
      };
      document.dispatchEvent(new Event("visibilitychange"));
      return promise;
    });
    expect(status).toBe(reply);
    if (reply === 401) await context.addCookies(cookies);
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Your name").fill("Later");
    await dialog.getByRole("button", { name: "Save your settings" }).click();
    await expect(dialog.getByRole("button", { name: "Saved" })).toBeVisible();
    await page.evaluate(() => {
      dispatchEvent(new Event("release"));
      const frame = Promise.withResolvers<void>();
      requestAnimationFrame(() => requestAnimationFrame(() => frame.resolve()));
      return frame.promise;
    });
    await expect(dialog.getByLabel("Your name")).toHaveValue("Later");
    expect(await page.evaluate(() => localStorage.getItem("house"))).toContain('"name":"Later"');
  });
}

test("joining and signing out in another tab close the previous person's forms immediately", async ({ context, page }) => {
  await fillHouse(context.request);
  await page.goto("/house");
  const settings = page.getByRole("button", { name: "You and how you get paid" });
  await settings.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Your name").fill("Unfinished");
  const { path } = await (await context.request.post("/api/invites", { data: {} })).json();
  const other = await context.newPage();
  await other.goto(path);
  await other.getByLabel("Your name").fill("Eva");
  await other.getByLabel("Password").fill("password4");
  await other.getByRole("button", { name: "Join house" }).click();
  await expect(other.getByRole("heading", { name: "Chores" })).toBeVisible();
  await expect(dialog).toBeHidden();
  await settings.click();
  await expect(dialog.getByLabel("Your name")).toHaveValue("Eva");
  await other.getByRole("link", { name: "House", exact: true }).click();
  await other.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem("house"))).toBeNull();
});

test("signing out still clears both tabs when the storage counter can't be written", async ({ context, page }) => {
  await fillHouse(context.request);
  await page.goto("/house");
  const other = await context.newPage();
  await other.goto("/house");
  await other.getByRole("button", { name: "You and how you get paid" }).click();
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException("Storage full", "QuotaExceededError"); };
  });
  await page.getByRole("button", { name: "Sign out" }).click();
  for (const tab of [page, other]) {
    await expect(tab.getByRole("button", { name: "Sign in" })).toBeVisible();
    expect(await tab.evaluate(() => localStorage.getItem("house"))).toBeNull();
  }
});

test("a changed cookie can't turn a pending edit into a change to another housemate", async ({ context, page }) => {
  await fillHouse(context.request);
  await page.goto("/house");
  const settings = page.getByRole("button", { name: "You and how you get paid" });
  await settings.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Your name").fill("Wrong person");
  await context.request.post("/api/login", { data: { name: "Allen", password: "password1" } });
  await dialog.getByRole("button", { name: "Save your settings" }).click();
  await expect(dialog).toBeHidden();
  await settings.click();
  await expect(dialog.getByLabel("Your name")).toHaveValue("Allen");
});

test("unchanged refreshes keep live details, but the offline copy doesn't", async ({ context, page }) => {
  await fillHouse(context.request);
  await context.request.put("/api/me", { data: { paypal: "PrivateHandle", ntfyTopic: "private-reminders" } });
  await page.goto("/house");
  const settings = page.getByRole("button", { name: "You and how you get paid" });
  await settings.click();
  const dialog = page.getByRole("dialog");
  const paypal = dialog.getByLabel("PayPal.Me name");
  const topic = dialog.getByLabel("Reminders by ntfy");
  await expect(paypal).toHaveValue("PrivateHandle");
  const refreshed = page.waitForResponse("**/api/house");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const response = await refreshed;
  const match = response.request().headers()["if-none-match"];
  expect(match).toBeTruthy();
  expect(response.headers().etag).toBe(match);
  // WebKit presents a revalidated response as 200. No snapshot should have travelled over the wire.
  await response.finished();
  expect((await response.request().sizes()).responseBodySize).toBe(0);
  await expect(topic).toHaveValue("private-reminders");
  const copy = await page.evaluate(() => localStorage.getItem("house"));
  expect(copy).toContain("Alder Road");
  expect(copy).not.toMatch(/PrivateHandle|private-reminders|NoahP|noah-p|noah@example.com/);

  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.waitForFunction(async () => !!(await caches.match("/")));
  await context.setOffline(true);
  await page.goto("/house");
  await settings.click();
  await expect(paypal).toBeDisabled();
  await expect(topic).toBeDisabled();
  await dialog.getByLabel("Your name").fill("Dani");
  await context.setOffline(false);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(paypal).toHaveValue("PrivateHandle");
  await expect(topic).toHaveValue("private-reminders");
  await context.request.put("/api/me", { data: { paypal: "NewHandle", ntfyTopic: "new-topic", zelle: "new@example.com" } });
  await dialog.getByRole("button", { name: "Save your settings" }).click();
  await expect(dialog.getByRole("button", { name: "Saved" })).toBeVisible();
  await expect(dialog.getByLabel("Your name")).toHaveValue("Dani");
  await expect(paypal).toHaveValue("NewHandle");
  await expect(topic).toHaveValue("new-topic");
  await expect(dialog.getByLabel("Zelle email or US phone")).toHaveValue("new@example.com");

  // An old build wrote the full response to disk. Don't show it, or leave it behind after an upgrade.
  const legacy = await (await context.request.get("/api/house")).json();
  await page.evaluate((house) => localStorage.setItem("house", JSON.stringify({ version: "old", house })), legacy);
  await context.setOffline(true);
  await page.goto("/house");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("house"))).toBeNull();
});
