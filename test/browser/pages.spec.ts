import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { fillHouse, test } from "./hearth.ts";

/** Boxes on the rota and the day buttons show "28 D" and "Mo" for lack of room, but are named in full. */
const shortened = (rule: string, html: string) => rule === "label-content-name-mismatch" && /class="cell |^<button type="button" aria-label="\w+day"/.test(html);

const problems = async (page: Page) =>
  (await new AxeBuilder({ page }).analyze()).violations.flatMap((v) => v.nodes.filter((n) => !shortened(v.id, n.html)).map((n) => `${v.id}: ${n.html.slice(0, 120)}`));

for (const [size, viewport] of [["computer", { width: 1280, height: 900 }], ["phone", { width: 360, height: 740 }]] as const) {
  test(`every page fits a ${size}, is accessible and logs no errors`, async ({ page, context }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.setViewportSize(viewport);

    await page.goto("/");
    await expect(page.getByRole("button", { name: "Set up house" })).toBeVisible();
    expect.soft(await problems(page), "setup").toEqual([]);

    await fillHouse(context.request);
    for (const path of ["/", "/money", "/supplies", "/notes", "/house"]) {
      await page.goto(path);
      await expect(page.getByRole("navigation")).toBeVisible();
      expect.soft(await page.locator(".turns:not(.many) .cell:visible").evaluateAll((cells) => cells.filter((c) => {
        const [when, who] = [".when", ".who"].map((s) => c.querySelector(s)!.getBoundingClientRect());
        return when!.bottom > who!.top && when!.left < who!.right;
      }).length), `${path} has a date over a name`).toBe(0);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} scrolls sideways`).toBeLessThanOrEqual(0);
      expect.soft(await problems(page), path).toEqual([]);
    }
    expect(errors).toEqual([]);
  });

  test(`every dialog is accessible on a ${size}`, async ({ page, context }) => {
    test.slow(); // One accessibility check per dialog adds up.
    await page.setViewportSize(viewport);
    await fillHouse(context.request);
    const phone = size === "phone";
    // On a phone, everything under Money is added from one menu.
    const openMoney = async (name: string, inMenu: string) => {
      await page.goto("/money");
      if (phone) await page.getByRole("button", { name: "Add", exact: true }).click();
      await page.getByRole("button", { name: phone ? inMenu : name, exact: true }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
    };
    for (const [name, inMenu] of [["Add expense", "Expense"], ["Add monthly bill", "Monthly bill"], ["Record another payment", "Payment between housemates"]] as const) {
      await openMoney(name, inMenu);
      expect.soft(await problems(page), name).toEqual([]);
    }
    for (const [path, button] of [["/", "Add chore"], ["/money", "Settle up with Noah"], ["/supplies", "Add item"], ["/supplies", "Edit Toilet roll"], ["/notes", "Add note"], ["/notes", "Edit Wi-Fi"], ["/house", "Allen"], ["/house", "Invite housemate"], ["/house", "You and how you get paid"], ["/house", "Notifications"], ["/house", "House settings"], ["/house", "Receipt scanning"]] as const) {
      await page.goto(path);
      await page.getByRole("button", { name: button }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      if (button === "Settle up with Noah") await expect(page.getByRole("checkbox", { name: /Weekly shop/ })).toBeChecked();
      expect.soft(await problems(page), button).toEqual([]);
    }
    await openMoney("Add monthly bill", "Monthly bill");
    await page.getByLabel("How is it split?").selectOption("percent");
    await page.getByLabel("Dain, percent").fill("40");
    await page.getByLabel("Lock Dain").click();
    await page.getByLabel("Allen, percent").fill("80");
    await expect(page.getByLabel("Allen, percent")).toHaveValue("60");
    expect.soft(await problems(page), "percentages").toEqual([]);
  });
}
