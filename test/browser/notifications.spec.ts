import { expect } from "@playwright/test";
import { fillHouse, test } from "./hearth.ts";

test("a housemate can choose notifications without overwriting changes from another device", async ({ context, page }) => {
  await fillHouse(context.request);
  await context.request.put("/api/house", { data: { name: "Alder Road", currency: "USD", timezone: "UTC", reminderHour: 18 } });
  await context.request.post("/api/login", { data: { name: "Allen", password: "password1" } });
  await page.goto("/house");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("button", { name: "House settings" })).toHaveCount(0);
  const open = page.getByRole("button", { name: "Notifications", exact: true });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Notifications" });
  const due = dialog.getByLabel("My chores due today");
  const overdue = dialog.getByLabel("My overdue chores");
  const low = dialog.getByLabel("Supplies running low");
  const turns = dialog.getByLabel("My turns are reassigned or swapped");
  const expenses = dialog.getByLabel("New expenses");
  const save = dialog.getByRole("button", { name: "Save notifications" });
  await expect(dialog).toContainText("18:00 (UTC)");
  await expect(due).toBeChecked();
  await expect(overdue).toBeChecked();
  await expect(low).toBeChecked();
  await expect(dialog.getByRole("checkbox", { checked: false })).toHaveCount(8);
  await expect(save).toBeDisabled();

  await low.uncheck();
  await low.check();
  await expect(save).toBeDisabled();
  await due.uncheck();
  await turns.check();
  await expenses.check();
  // The other device changes a setting that was touched but reverted here.
  const other = await context.request.put("/api/me/notifications", { data: { lowSupplies: false } });
  await expect(other).toBeOK();
  await save.click();
  await expect(dialog.getByRole("button", { name: "Saved" })).toBeVisible();
  await expect(low).not.toBeChecked();

  await page.reload();
  await open.click();
  await expect(due).not.toBeChecked();
  await expect(overdue).toBeChecked();
  await expect(low).not.toBeChecked();
  await expect(turns).toBeChecked();
  await expect(expenses).toBeChecked();
  await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(3);
  await expect(save).toBeDisabled();
});
