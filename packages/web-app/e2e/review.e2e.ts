import { expect, test } from "@playwright/test";

const root = process.env["TK_E2E_WORKSPACE"]!;
const taskId = process.env["TK_E2E_TASK"]!;

/** The project key `tk web` registered for the throwaway workspace. */
const projectKey = async (request: import("@playwright/test").APIRequestContext): Promise<string> => {
  const response = await request.post("/api/rpc", { data: { v: 2, method: "workspaces.list", params: {} } });
  const body = (await response.json()) as { value: { workspaces: { key: string; path: string }[] } };
  const found = body.value.workspaces.find((w) => w.path === root) ?? body.value.workspaces.find((w) => root.endsWith(w.path));
  if (found === undefined) throw new Error(`no workspace for ${root}`);
  return found.key;
};

test("review a diff: comment on a line, reply, resolve, send to the agent", async ({ page, request }) => {
  const key = await projectKey(request);
  await page.goto(`/p/${key}/tasks/${taskId}/diff`);

  // The file list and the first file's diff.
  await expect(page.getByTestId("file-row")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "＋ comment on file" })).toBeVisible();

  // Click an added line: an inline composer opens on it; ⌘↵ and the button both submit.
  await page.locator('[data-line-type="change-addition"] [data-line-number-content]').first().click();
  const draft = page.getByTestId("draft-card");
  await expect(draft).toBeVisible();
  await draft.getByRole("textbox").fill("rename this");
  await draft.getByRole("button", { name: "Comment", exact: true }).click();
  const card = page.getByTestId("thread-card");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("rename this");
  await expect(card).toContainText("open");
  await expect(page.getByTestId("review-header")).toContainText("1 open");

  // Reply in the thread.
  await card.getByLabel("reply").fill("done in the next commit");
  await card.getByRole("button", { name: "Reply" }).click();
  await expect(card.getByTestId("comment")).toHaveCount(2);

  // A second comment, on the file, so there is something open to send after the first is resolved.
  await page.getByRole("button", { name: "＋ comment on file" }).click();
  await page.getByTestId("draft-card").getByRole("textbox").fill("overall looks fine");
  await page.getByTestId("draft-card").getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByTestId("thread-card")).toHaveCount(2);

  // Resolve the line thread: it settles (✓ resolved) and the count follows.
  await page.locator('[data-testid="thread-card"]', { hasText: "rename this" }).getByRole("button", { name: "✓ done" }).click();
  await expect(page.locator('[data-testid="thread-card"][data-status="resolved"]')).toHaveCount(1);
  await expect(page.getByTestId("review-header")).toContainText("1 open · 1 ✓");

  // Send what is open: the sent panel lists the card, the thread turns `sent`, nothing is left to send.
  const send = page.getByRole("button", { name: /send to agent \(1\)/ });
  await send.click();
  await expect(page.getByTestId("sent-panel")).toContainText("overall looks fine");
  await expect(page.locator('[data-testid="thread-card"][data-status="sent"]')).toHaveCount(1);
  await expect(page.getByRole("button", { name: /send to agent \(0\)/ })).toBeDisabled();
});
