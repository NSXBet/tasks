import { expect, test } from "@playwright/test";

const root = process.env["TK_E2E_WORKSPACE"]!;
const bundle = (process.env["TK_E2E_BUNDLE"] ?? "").split(",");

test.skip(bundle.length < 2, "needs the temp workspace the config creates (no TK_E2E_URL)");

/** The project key `tk web` registered for the throwaway workspace. */
const projectKey = async (request: import("@playwright/test").APIRequestContext): Promise<string> => {
  const response = await request.post("/api/rpc", { data: { v: 2, method: "workspaces.list", params: {} } });
  const body = (await response.json()) as { value: { workspaces: { key: string; path: string }[] } };
  const found = body.value.workspaces.find((w) => w.path === root) ?? body.value.workspaces.find((w) => root.endsWith(w.path));
  if (found === undefined) throw new Error(`no workspace for ${root}`);
  return found.key;
};

test("a `tk review a b` link: open the bundle, comment on a line, send to the agent, approve and land on the next", async ({ page, request }) => {
  const key = await projectKey(request);
  const [first, second] = bundle as [string, string];

  // What `tk review a b` prints: the old address with ?review= and ?ws=; it lands on the new app's task view.
  await page.goto(`/tasks/${first}?review=${first},${second}&ws=${encodeURIComponent(root)}`);
  await expect(page).toHaveURL(new RegExp(`/p/${key}/tasks/${first}\\?review=`));
  await expect(page.getByRole("heading", { name: "Bundle first" })).toBeVisible();
  await expect(page.getByTestId("tally")).toHaveText("0 approved · 0 rejected · 2 left");

  // The Diff tab carries the real diff; a click on a line opens the composer.
  await page.getByRole("tab", { name: /^DIFF/ }).click();
  await expect(page.getByTestId("file-row")).toHaveCount(1);
  await page.locator('[data-line-type="change-addition"] [data-line-number-content]').first().click();
  const draft = page.getByTestId("draft-card");
  await draft.getByRole("textbox").fill("name this constant");
  await draft.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByTestId("thread-card")).toContainText("name this constant");

  // Send to the agent: the thread turns `sent`.
  await page.getByRole("button", { name: /send to agent \(1\)/ }).click();
  await expect(page.getByTestId("sent-panel")).toContainText("name this constant");
  await expect(page.locator('[data-testid="thread-card"][data-status="sent"]')).toHaveCount(1);

  // Approve moves to the next task of the bundle (the bundle stays in the address) and the tally follows.
  await page.getByRole("button", { name: "✓ approve → next" }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${key}/tasks/${second}\\?review=`));
  await expect(page.getByRole("heading", { name: "Bundle second" })).toBeVisible();
  await expect(page.getByTestId("tally")).toHaveText("1 approved · 0 rejected · 1 left");
});

test("/review redirects to the full diff page of the first reviewable task; with a bundle, in bundle order", async ({ page, request }) => {
  const key = await projectKey(request);
  const [first, second] = bundle as [string, string];
  await page.goto("/review");
  await expect(page).toHaveURL(new RegExp(`/p/${key}/tasks/[^/]+/diff`));
  await expect(page.getByTestId("diff-page")).toBeVisible();
  // `/review` is never the resting address: back goes to where we came from, not to /review.
  await page.goto(`/review?review=${second},${first}`);
  await expect(page).toHaveURL(new RegExp(`/p/${key}/tasks/${second}/diff\\?review=`));
  await expect(page.getByTestId("diff-page")).toBeVisible();
  // The shell's Review entry and key 5 land on the same place.
  await expect(page.getByTestId("review-count")).not.toBeEmpty();
  await page.goto(`/p/${key}`);
  await page.keyboard.press("5");
  await expect(page).toHaveURL(new RegExp(`/p/${key}/tasks/[^/]+/diff`));
});

test("Enter on the task view opens the task modal (?task=), Esc closes it", async ({ page, request }) => {
  const key = await projectKey(request);
  const [first] = bundle as [string, string];
  await page.goto(`/p/${key}/tasks/${first}`);
  await expect(page.getByRole("heading", { name: "Bundle first" })).toBeVisible();
  await page.locator("body").click({ position: { x: 5, y: 300 } });
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`task=${first}`));
  await expect(page.getByTestId("task-modal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("task-modal")).toBeHidden();
  await expect(page).not.toHaveURL(/task=/);
});
