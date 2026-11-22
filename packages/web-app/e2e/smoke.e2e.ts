import { expect, test } from "@playwright/test";

test("the shell loads and the left bar opens the list in the new app", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "tk web" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Inbox" })).toBeVisible();
  await page.getByRole("link", { name: /^List/ }).click();
  await expect(page).toHaveURL(/\/p\/[^/]+\/list$/);
  await expect(page.getByTestId("filterbar")).toBeVisible();
});
