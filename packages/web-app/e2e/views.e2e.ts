import { expect, test } from "@playwright/test";

const ids = (process.env["TK_E2E_IDS"] ?? "").split(",");

test.skip(ids.length < 2, "needs the temp workspace the config creates (no TK_E2E_URL)");

test("old links land on the new screens; search, filter, new issue, drag on the board, graph, insights, doors", async ({ page }) => {
  // The redirect table: /list goes to the new app's address, project key in it.
  await page.goto("/list");
  await expect(page).toHaveURL(/\/p\/[^/]+\/list$/);
  const key = /\/p\/([^/]+)\/list$/.exec(page.url())![1]!;
  await expect(page.getByTestId("list")).toBeVisible();
  await expect(page).toHaveTitle("tk web · list");
  await expect(page.getByTestId("count-list")).not.toHaveText("");

  // Search box (`/` focuses it) and the filter bar.
  await page.keyboard.press("/");
  await expect(page.getByRole("textbox", { name: "search issues" })).toBeFocused();
  await page.keyboard.type("E2E first");
  await expect(page.locator(".lrow")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.getByRole("textbox", { name: "search issues" }).fill("");
  await page.getByTestId("filterbar").getByRole("button", { name: /^Review/ }).click();
  await expect(page.locator(".lrow").filter({ hasText: "E2E second task" })).toHaveCount(1);
  await page.getByTestId("filterbar").getByRole("button", { name: /^All/ }).click();

  // New issue with `n`.
  const title = `Created by e2e ${Date.now()}`;
  await page.keyboard.press("n");
  const dialog = page.getByTestId("new-issue");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "title" }).fill(title);
  await dialog.getByRole("textbox", { name: "title" }).press("Enter");
  await expect(page.getByText(/^created /)).toBeVisible();
  const row = page.locator(".lrow").filter({ hasText: title });
  await expect(row).toHaveCount(1);

  // The row's door links and its modal.
  await expect(row.getByRole("link", { name: "± review" })).toHaveClass(/off/);
  await row.click();
  await expect(page).toHaveURL(/[?&]task=/);
  await expect(page.getByTestId("task-modal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("task-modal")).toBeHidden();
  const first = page.locator(".lrow").filter({ hasText: "E2E first task" });
  await first.getByRole("link", { name: "❐ task" }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${key}/tasks/${ids[0]}`));
  await page.goBack();

  // Board: number key 2, then drag the new card from Open to In progress.
  await page.keyboard.press("2");
  await expect(page).toHaveURL(new RegExp(`/p/${key}/board$`));
  const card = page.locator('[data-col="open"] article').filter({ hasText: title });
  await expect(card).toHaveCount(1);
  await card.dragTo(page.locator('[data-col="in_progress"]'));
  await expect(page.locator('[data-col="in_progress"] article').filter({ hasText: title })).toHaveCount(1);
  await expect(page.getByText(/→ In progress$/)).toBeVisible();
  // It is written: reload and it is still there.
  await page.reload();
  await expect(page.locator('[data-col="in_progress"] article').filter({ hasText: title })).toHaveCount(1);

  // Graph and Insights.
  await page.keyboard.press("3");
  await expect(page).toHaveURL(new RegExp(`/p/${key}/graph$`));
  await expect(page.getByTestId("graph-center")).toBeVisible();
  await page.keyboard.press("4");
  await expect(page).toHaveURL(new RegExp(`/p/${key}/insights$`));
  await expect(page.getByRole("region", { name: "Ready now" })).toBeVisible();
  await page.keyboard.press("1");
  await expect(page).toHaveURL(new RegExp(`/p/${key}/list$`));
});
