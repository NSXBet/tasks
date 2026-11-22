import { expect, test } from "@playwright/test";

const ids = (process.env["TK_E2E_IDS"] ?? "").split(",");

test.skip(ids.length < 2, "needs the temp workspace the config creates (no TK_E2E_URL)");

test("open a task in a bundle, comment on its evidence, approve and land on the next", async ({ page }) => {
  await page.goto("/");
  // The project key is what the server says it is serving.
  const key = await page.evaluate(() => new Promise<string>((resolve, reject) => {
    const socket = new WebSocket(`ws://${location.host}/ws`);
    socket.onmessage = (message) => { const data = JSON.parse(String(message.data)) as { type?: string; project?: string }; if (data.type === "hello" && data.project) { socket.close(); resolve(data.project); } };
    socket.onerror = () => reject(new Error("no /ws"));
  }));
  const [first, second] = ids as [string, string];

  await page.goto(`/p/${key}/tasks/${first}?review=${first},${second}`);
  await expect(page.getByRole("heading", { name: "E2E first task" })).toBeVisible();
  await expect(page.getByTestId("tally")).toHaveText("0 approved · 0 rejected · 2 left");
  await expect(page.getByRole("tab", { name: "EVIDENCE · 1" })).toHaveAttribute("aria-selected", "true");

  // The evidence image loads from the blob route, then a comment becomes a review thread.
  const image = page.locator("#evImage");
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await image.click();
  const box = page.getByLabel("comment on this evidence");
  await expect(box).toBeFocused();
  await box.fill("the heading is too small");
  await box.press("Enter");
  await expect(page.getByTestId("toast").filter({ hasText: /^commented at evidence:ev-/ })).toBeVisible();
  await expect(page.getByTestId("ev-threads").getByTestId("thread-row")).toHaveCount(1);
  await page.getByRole("tab", { name: /^COMMENTS/ }).click();
  await expect(page).toHaveURL(/tab=comments/);
  await expect(page.getByText("the heading is too small")).toBeVisible();

  // Approve moves to the next task of the bundle and the tally follows.
  await page.getByRole("button", { name: "✓ approve → next" }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${second}\\?`));
  await expect(page.getByRole("heading", { name: "E2E second task" })).toBeVisible();
  await expect(page.getByTestId("tally")).toHaveText("1 approved · 0 rejected · 1 left");
  await expect(page.getByRole("button", { name: "✓ approve" })).toBeVisible();
});
