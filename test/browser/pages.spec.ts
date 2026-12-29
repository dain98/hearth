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
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} scrolls sideways`).toBeLessThanOrEqual(0);
      expect.soft(await problems(page), path).toEqual([]);
    }
    for (const [path, button] of [["/", "Add chore"], ["/money", "Add expense"], ["/money", "Add monthly bill"], ["/money", "Record another payment"], ["/supplies", "Add item"], ["/notes", "Add note"], ["/notes", "Edit Wi-Fi"]] as const) {
      await page.goto(path);
      await page.getByRole("button", { name: button }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      expect.soft(await problems(page), button).toEqual([]);
    }
    await page.goto("/money");
    await page.getByRole("button", { name: "Add monthly bill" }).click();
    await page.getByLabel("How is it split?").selectOption("percent");
    await page.getByLabel("Dain, percent").fill("40");
    await page.getByLabel("Lock Dain").click();
    await page.getByLabel("Allen, percent").fill("80");
    await expect(page.getByLabel("Allen, percent")).toHaveValue("60");
    expect.soft(await problems(page), "percentages").toEqual([]);
    await page.goto("/money");
    await page.locator(".row", { hasText: "Rent" }).click();
    await page.getByRole("button", { name: "Already paid?" }).click();
    await expect(page.getByRole("button", { name: /^Add \w+'s, due / })).toHaveCount(2);
    expect.soft(await problems(page), "already paid").toEqual([]);
    expect(errors).toEqual([]);
  });
}
