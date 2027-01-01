import { expect } from "@playwright/test";
import { fillHouse, test } from "./hearth.ts";

test("a new house: set up, add a chore, invite someone, share a cost, sign back in", async ({ page, browser }) => {
  await page.goto("/");
  await page.getByLabel("What do you call the house?").fill("Alder Road");
  await page.getByLabel("Currency").selectOption("USD");
  await page.getByLabel("Your name").fill("Dain");
  await page.getByLabel("Password").fill("password1");
  await page.getByRole("button", { name: "Set up house" }).click();

  await page.getByRole("button", { name: "Add chore" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Chore", { exact: true }).fill("Bins");
  await dialog.getByRole("button", { name: "Add chore" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("One chore for you this week");
  await page.getByRole("button", { name: "Mark as done: Bins" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Nothing left for you this week");

  await page.getByRole("link", { name: "House", exact: true }).click();
  await page.getByRole("button", { name: "Invite housemate" }).click();
  const link = await page.getByLabel(/^Link/).inputValue();
  const guest = await (await browser.newContext()).newPage();
  await guest.goto(link);
  await guest.getByLabel("Your name").fill("Allen");
  await guest.getByLabel("Password").fill("password2");
  await guest.getByRole("button", { name: "Join house" }).click();
  await expect(guest.getByRole("heading", { level: 1 })).toHaveText("Nothing left for you this week");
  await guest.context().close();
  await page.getByRole("button", { name: "Close" }).click();

  await page.goto("/money");
  await page.getByRole("button", { name: "Add expense" }).click();
  await dialog.getByLabel("What was it for?").fill("Pizza");
  await dialog.getByLabel("Amount (USD)").fill("24.50");
  await dialog.getByRole("button", { name: "Add expense" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You're owed $12.25");
  await page.getByRole("button", { name: /Allen pays you/ }).click();
  await dialog.getByRole("button", { name: "Mark $12.25 as paid" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Everyone is settled up");

  await page.goto("/house");
  await page.getByRole("button", { name: "You and how you get paid" }).click();
  await dialog.getByLabel("Your name").fill("allen");
  await dialog.getByRole("button", { name: "Save your settings" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Someone here already uses that name.");
  await dialog.getByLabel("Your name").fill("Dainy");
  await dialog.getByRole("button", { name: "Save your settings" }).click();
  await expect(dialog.getByRole("button", { name: "Saved" })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Your name").fill("dainy");
  await page.getByLabel("Password").fill("password1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Chores" })).toBeVisible();
});

test("on a phone: add from the menu, open a bill from its list, mark something as run out", async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await fillHouse(context.request);
  await page.goto("/money");
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await dialog.getByRole("button", { name: "Expense" }).click();
  await dialog.getByLabel("What was it for?").fill("Cake");
  await dialog.getByLabel("Amount (USD)").fill("9");
  await dialog.getByRole("button", { name: "Change who shares this" }).click();
  await dialog.getByRole("checkbox", { name: "Noah" }).uncheck();
  await dialog.getByRole("button", { name: "Add a note" }).click();
  await dialog.getByLabel("Note").fill("Chocolate");
  await dialog.getByRole("button", { name: "Add expense" }).click();
  await expect(page.getByRole("button", { name: /Cake.*your share \$4\.50/ })).toContainText("Chocolate");

  await page.getByRole("button", { name: /^Monthly bills/ }).click();
  await dialog.getByRole("button", { name: /^Rent/ }).click();
  await dialog.getByLabel("Amount (USD)").fill("2500");
  await dialog.getByRole("button", { name: "Save bill" }).click();
  await expect(dialog).toHaveCount(1);
  await expect(dialog).toContainText("$2,500.00");

  await page.goto("/supplies");
  await page.getByRole("button", { name: "Edit Toilet roll" }).click();
  await dialog.getByRole("button", { name: "It's run out" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Buy toilet roll");
  await expect(page.getByRole("link", { name: /^Supplies ?, something to buy$/ })).toBeVisible();
});

test("people in a chore can be dragged, moved by keyboard and slid away", async ({ page, context }) => {
  await fillHouse(context.request);
  await page.goto("/");
  await page.getByRole("button", { name: "Add chore" }).click();
  const people = page.getByRole("group", { name: "People" });
  const rows = people.locator(".slide");
  const names = () => people.locator(".person").allTextContents();
  await expect(rows).toHaveCount(3);

  const box = (await rows.nth(2).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 2 * 56, { steps: 8 });
  await page.mouse.up();
  await expect.poll(names).toEqual([expect.stringContaining("Noah"), "You", "Allen"]);

  await rows.nth(0).press("ArrowDown");
  await expect.poll(async () => (await names())[1]).toContain("Noah");

  await rows.nth(2).press("ArrowRight");
  await people.getByRole("button", { name: "Delete Allen" }).click();
  await expect(rows).toHaveCount(2);
});

test("only the host is offered to invite someone", async ({ page, context }) => {
  await fillHouse(context.request);
  const invite = page.getByRole("button", { name: "Invite housemate" });
  await page.goto("/house");
  await expect(invite).toBeVisible();
  await context.request.post("/api/login", { data: { name: "Allen", password: "password1" } });
  await page.goto("/house");
  await expect(page.getByRole("listitem").filter({ hasText: "Allen" })).toBeVisible();
  await expect(invite).toHaveCount(0);
});

test("a receipt photo fills in the shop, total and date", async ({ page, context }) => {
  await fillHouse(context.request);
  await page.goto("/money");
  const year = new Date().getUTCFullYear() - 1;
  const receipt = (total: string, day: number) => page.evaluate(({ year, total, day }) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 700, height: 560 });
    const c = canvas.getContext("2d")!;
    c.fillStyle = "#fff";
    c.fillRect(0, 0, 700, 560);
    c.fillStyle = "#222";
    c.font = "26px monospace";
    ["CORNER MARKET", `12/${day}/${year}`, "", "Milk              1.55", "Coffee beans      8.75", "Subtotal         10.30", "Tax               0.82", `TOTAL           $${total}`]
      .forEach((line, i) => c.fillText(line, 50, 70 + i * 52));
    return canvas.toDataURL("image/png").split(",")[1]!;
  }, { year, total, day }).then((png) => ({ name: "receipt.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") }));
  await page.locator(".page-head input[type=file]").setInputFiles(await receipt("11.12", 24));
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("status")).toContainText("Found a total of $11.12", { timeout: 30_000 });
  await expect(dialog.getByLabel("What was it for?")).toHaveValue("CORNER MARKET");
  await expect(dialog.getByLabel("Date")).toHaveValue(/-12-24$/);
  const again = dialog.locator("input[type=file]");
  await again.setInputFiles(await receipt("20.00", 25));
  await expect(dialog.getByRole("status")).toContainText("$20.00");
  await expect(dialog.getByLabel("Amount (USD)")).toHaveValue("20.00");
  await expect(dialog.getByLabel("Date")).toHaveValue(`${year}-12-25`);
  await dialog.getByLabel("Amount (USD)").fill("19");
  await dialog.getByLabel("Date").fill(`${year}-12-21`);
  await dialog.getByLabel("What was it for?").fill("My shop");
  await again.setInputFiles(await receipt("11.12", 24));
  await expect(dialog.getByRole("status")).toContainText("$11.12");
  await expect(dialog.getByLabel("Amount (USD)")).toHaveValue("19");
  await expect(dialog.getByLabel("Date")).toHaveValue(`${year}-12-21`);
  await expect(dialog.getByLabel("What was it for?")).toHaveValue("My shop");
});

test("an overdue fortnightly chore survives an edit that's undone", async ({ page, context }) => {
  await fillHouse(context.request);
  const { today } = await (await context.request.get("/api/house")).json();
  const weekday = (new Date(today).getUTCDay() + 6) % 7;
  const lastWeek = new Date(Date.parse(today) - 7 * 86_400_000).toISOString().slice(0, 10);
  await context.request.post("/api/chores", { data: { name: "Oven", schedule: { kind: "week", every: 2, days: [weekday] }, turnBy: "time", rotation: [1, 2], startOn: lastWeek } });
  await page.goto("/");
  await page.getByRole("button", { name: "Edit Oven" }).click();
  const dialog = page.getByRole("dialog");
  const days = dialog.getByRole("group", { name: "Days" }).getByRole("button");
  await days.nth((weekday + 1) % 7).click();
  await days.nth(weekday).click();
  await dialog.getByLabel("Chore", { exact: true }).fill("Oven clean");
  await dialog.getByRole("button", { name: "Save chore" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("row", { name: /Oven clean/ }).getByRole("button", { name: /, late$/ })).toBeVisible();
});

test("without a connection, the last version of the house still opens, until signing out", async ({ page, context }) => {
  await fillHouse(context.request);
  await page.goto("/money");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You owe $21.81");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; while (!(await caches.match("/"))) await new Promise((r) => setTimeout(r, 50)); });
  await context.setOffline(true);
  await page.goto("/supplies");
  await expect(page.getByRole("status")).toContainText("You're seeing the last version that loaded.");
  await expect(page.getByRole("button", { name: "Edit Toilet roll" })).toBeVisible();
  await page.getByRole("link", { name: "House", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("alert")).toContainText("you're still signed in");
  await context.setOffline(false);

  // Another tab's reply arrives after this one has signed out.
  const other = await context.newPage();
  await other.goto("/money");
  await expect(other.getByRole("heading", { level: 1 })).toHaveText("You owe $21.81");
  // Held back inside the page, because Playwright can't do it in WebKit once there's a service worker.
  await other.evaluate(() => {
    const real = window.fetch;
    window.fetch = async (...args) => {
      const res = await real(...args);
      if (String(args[0]).endsWith("/api/house")) await new Promise((r) => { addEventListener("release", r, { once: true }); Object.assign(window, { held: true }); });
      return res;
    };
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await other.waitForFunction(() => "held" in window);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await other.evaluate(() => dispatchEvent(new Event("release")));
  await other.waitForTimeout(300);
  expect(await page.evaluate(() => localStorage.getItem("house"))).toBeNull();
});

test("settle up records just rent, leaving water and trash unpaid", async ({ page, context }) => {
  const { request } = context;
  await fillHouse(request);
  const { today, expenses } = await (await request.get("/api/house")).json();
  const water = expenses[0];
  const split = { equally: [1, 2, 3] };
  expect((await request.put(`/api/expenses/${water.id}`, {
    headers: { "If-Match": `"${water.revision}"` },
    data: { description: "Water", amount: 10600, payerId: 3, date: today, split },
  })).ok()).toBe(true);
  const rent = { exactly: [{ memberId: 1, amount: 165000 }, { memberId: 2, amount: 190000 }, { memberId: 3, amount: 165000 }] };
  for (const expense of [{ description: "Rent", amount: 520000, split: rent }, { description: "Trash", amount: 8961, split }]) {
    expect((await request.post("/api/expenses", {
      headers: { "Idempotency-Key": crypto.randomUUID() }, data: { ...expense, payerId: 3, date: today },
    })).ok()).toBe(true);
  }
  await page.goto("/money");
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("You owe $1,715.20");
  await page.getByRole("button", { name: "Settle up with Noah" }).click();
  const dialog = page.getByRole("dialog");
  const rentShare = dialog.getByRole("checkbox", { name: /Rent.*\$1,650.00/ });
  const waterShare = dialog.getByRole("checkbox", { name: /Water.*\$35.33/ });
  const trashShare = dialog.getByRole("checkbox", { name: /Trash.*\$29.87/ });
  for (const share of [rentShare, waterShare, trashShare]) await expect(share).toBeChecked();
  await expect(dialog.getByRole("button", { name: "Mark $1,715.20 as paid" })).toBeEnabled();
  await waterShare.uncheck();
  await trashShare.uncheck();
  await expect(dialog.getByRole("status")).toContainText("$65.20");
  const paypal = dialog.getByRole("link", { name: "Pay Noah with PayPal" });
  await dialog.getByRole("button", { name: "Select all" }).click();
  await dialog.getByRole("button", { name: "Clear all" }).click();
  await expect(paypal).toBeHidden();
  await expect(dialog.getByRole("button", { name: "Mark as paid" })).toBeDisabled();
  await rentShare.check();
  await dialog.getByRole("button", { name: "Enter amount instead" }).click();
  const amount = dialog.getByLabel("Amount (USD)");
  await expect(amount).toHaveValue("1650.00");
  for (const invalid of ["", "0", "1.001", "1715.21"]) {
    await amount.fill(invalid);
    await expect(paypal).toBeHidden();
    await expect(dialog.getByRole("button", { name: "Mark as paid" })).toBeDisabled();
  }
  await amount.fill("12.75");
  await expect(paypal).toHaveAttribute("href", "https://paypal.me/NoahP/12.75USD");
  await dialog.getByRole("button", { name: "Choose expenses instead" }).click();
  await expect(dialog.getByRole("status")).toContainText("$65.20");
  await expect(paypal).toHaveAttribute("href", "https://paypal.me/NoahP/1650.00USD");
  await expect(dialog.getByRole("link", { name: "Pay Noah with Venmo" })).toHaveAttribute("href", /amount=1650\.00&/);
  await dialog.getByRole("button", { name: "Pay Noah with Zelle" }).click();
  await expect(dialog.getByLabel("Zelle amount")).toHaveValue("1650.00");
  await dialog.getByRole("button", { name: "Add a note" }).click();
  await dialog.getByLabel("Note").fill("January rent");
  await dialog.getByRole("button", { name: "Mark $1,650.00 as paid" }).click();
  await expect(heading).toHaveText("You owe $65.20");
  await page.reload();
  await expect(heading).toHaveText("You owe $65.20");
  await expect(page.getByRole("button", { name: /Allen pays Noah/ })).toContainText("$1,965.20");
  await page.getByRole("button", { name: /You paid Noah back.*January rent/ }).click();
  await expect(dialog).toContainText("January rent");
  await expect(dialog).toContainText("$1,650.00");
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Settle up with Noah" }).click();
  await expect(waterShare).toBeChecked();
  await expect(trashShare).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /Rent/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Enter amount instead" }).click();
  await amount.fill("10");
  await dialog.getByRole("button", { name: "Mark $10.00 as paid" }).click();
  await expect(heading).toHaveText("You owe $55.20");
});

test("part of a debt can be paid", async ({ page, context }) => {
  await fillHouse(context.request);
  await page.goto("/money");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You owe $21.81");
  await page.getByRole("button", { name: "Record another payment" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Who did they pay?").selectOption("Noah");
  await dialog.getByLabel("Amount (USD)").fill("10");
  await dialog.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("You owe $11.81");
});

test("a payment form left open still notices the same payment made elsewhere", async ({ page, context }) => {
  await fillHouse(context.request);
  await page.goto("/money");
  await page.getByRole("button", { name: "Record another payment" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Amount (USD)").fill("10");
  const { ledger } = await (await context.request.get("/api/house")).json();
  await context.request.post("/api/payments", { headers: { "Idempotency-Key": crypto.randomUUID() }, data: { from: 1, to: 3, amount: 1000, after: ledger } });
  const refreshed = page.waitForResponse("**/api/house");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await refreshed;
  await expect(page.getByRole("heading", { level: 1, includeHidden: true })).toHaveText("You owe $11.81");
  await dialog.getByRole("button", { name: "Record payment" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Someone just recorded that same payment");
});

test("settling up records the amount that was shown, even if more is owed by then", async ({ page, context }) => {
  await fillHouse(context.request);
  await page.goto("/money");
  await page.getByRole("button", { name: "Settle up with Noah" }).click();
  const payPal = page.getByRole("link", { name: "Pay Noah with PayPal" });
  await expect(payPal).toBeVisible();
  const { today } = await (await context.request.get("/api/house")).json();
  await context.request.post("/api/expenses", { headers: { "Idempotency-Key": crypto.randomUUID() }, data: { description: "Lamp", amount: 3000, payerId: 3, date: today, split: { equally: [1, 2, 3] } } });
  const refreshed = page.waitForResponse("**/api/house");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await refreshed;
  const heading = page.getByRole("heading", { level: 1, includeHidden: true });
  await expect(heading).toHaveText("You owe $31.81");
  await expect(page.getByRole("dialog").getByRole("heading")).toHaveText("You pay Noah");
  await expect(page.getByRole("checkbox", { name: /Weekly shop.*\$21.81/ })).toBeChecked();
  await expect(page.getByRole("dialog").getByRole("status")).toContainText("This has changed since you opened it.");
  await expect(payPal).toBeHidden();
  await page.getByRole("button", { name: "Mark $21.81 as paid" }).click();
  await expect(heading).toHaveText("You owe $10.00");
});

test("saving other settings doesn't undo a name changed elsewhere", async ({ page, context }) => {
  await fillHouse(context.request);
  await page.goto("/house");
  await page.getByRole("button", { name: "You and how you get paid" }).click();
  await context.request.put("/api/me", { data: { name: "Dainy", color: "#edbd45", ntfyTopic: "", paypal: "", venmo: "", zelle: "" } });
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Venmo username").fill("dainy");
  await dialog.getByRole("button", { name: "Save your settings" }).click();
  await expect(dialog.getByRole("button", { name: "Saved" })).toBeVisible();
  await expect(dialog.getByLabel("Your name")).toHaveValue("Dainy");
});

test("a payment from someone who owes you is suggested the right way round", async ({ page, context }) => {
  await fillHouse(context.request);
  const { today } = await (await context.request.get("/api/house")).json();
  await context.request.post("/api/expenses", { headers: { "Idempotency-Key": crypto.randomUUID() }, data: { description: "Sofa", amount: 90_000, payerId: 1, date: today, split: { equally: [1, 2, 3] } } });
  await page.goto("/money");
  await page.getByRole("button", { name: "Record another payment" }).click();
  await expect(page.getByLabel("Who paid?").locator("option:checked")).toHaveText(/Allen|Noah/);
  await expect(page.getByLabel("Who did they pay?").locator("option:checked")).toHaveText("Dain (you)");
});
