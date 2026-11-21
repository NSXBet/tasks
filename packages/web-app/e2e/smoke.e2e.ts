import { expect, test } from "@playwright/test";

test("the shell loads and the legacy link works", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "tk web" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Inbox" })).toBeVisible();
  await page.getByRole("link", { name: "List" }).click();
  await expect(page).toHaveURL(/\/legacy\/list/);
  await expect(page.locator(".navitem[data-view=list]")).toBeVisible();
});
