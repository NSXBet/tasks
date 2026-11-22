/**
 * The Inbox loop end to end, across two projects: an agent asks two questions on a task in the e2e workspace
 * (`tk ask --session`), another agent writes on a task in a second temp project (`tk say`), the Inbox lists both
 * (the second one arriving live over /ws), the project filter narrows, answering sends one reply, and
 * `tk deliveries --session` then lists the answer for the asking session. Everything runs through the real
 * CLI with this run's TK_STATE_DIR; `tk deliveries` talks to a daemon in a temp TK_RUNTIME_DIR (never the
 * person's own daemon), which exits by itself when idle.
 */
import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.env["TK_E2E_WORKSPACE"];
const state = process.env["TK_E2E_STATE"];
test.skip(root === undefined || state === undefined, "needs the temp workspace the config creates (no TK_E2E_URL)");

const tkEntry = join(import.meta.dirname, "..", "..", "cli", "src", "tk.ts");
const base = realpathSync(mkdtempSync(join(tmpdir(), "tk-e2e-inbox-")));
const env = {
  ...process.env,
  TK_STATE_DIR: state!,
  TK_RUNTIME_DIR: join(base, "run"),
  GIT_AUTHOR_NAME: "e2e", GIT_AUTHOR_EMAIL: "e2e@example.test", GIT_COMMITTER_NAME: "e2e", GIT_COMMITTER_EMAIL: "e2e@example.test",
};
/** `TK_E2E_SHOTS=<dir>`: save screenshots of the Inbox (evidence for a review); off by default. */
const shot = async (page: import("@playwright/test").Page, name: string): Promise<void> => {
  const dir = process.env["TK_E2E_SHOTS"];
  if (dir !== undefined && dir !== "") await page.screenshot({ path: join(dir, `${name}.png`), fullPage: false });
};
const tk = (cwd: string, ...args: string[]): string => execFileSync("bun", [tkEntry, ...args], { cwd, env, encoding: "utf8" });

const SESSION = `e2e-inbox-${Date.now()}`;
const ASK = [
  "Two decisions before I write the schema.",
  "",
  ":::question",
  "Which storage?",
  "- [ ] Files — simplest",
  "- [ ] SQLite — indexed",
  "Recommended: SQLite",
  "Stopped: the schema waits on this",
  ":::",
  "",
  ":::question-multi",
  "Which front ends first?",
  "- [ ] Web",
  "- [ ] TUI",
  "Holds up: the release notes",
  ":::",
].join("\n");

test("an agent's questions in one project and a message in another reach the Inbox; one Send answers; the answer is delivered to the session", async ({ page }) => {
  test.setTimeout(120_000);
  mkdirSync(join(base, "run"), { recursive: true });
  // Project 1 (the e2e workspace): a task with two questions.
  const asked = tk(root!, "q", "Inbox: pick the storage").trim().split("\n").pop()!;
  tk(root!, "ask", asked, "--session", SESSION, ASK);
  // Project 2: a second temp repo with a task (the message comes after the page is open).
  const other = join(base, "other");
  mkdirSync(other, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: other, env });
  tk(other, "init");
  const said = tk(other, "q", "Inbox: staging deploy").trim().split("\n").pop()!;

  await page.goto("/inbox");
  await expect(page).toHaveTitle("tk web · inbox");
  const askRow = page.getByTestId("inbox-row").filter({ hasText: "Inbox: pick the storage" });
  await expect(askRow).toHaveCount(1);
  await expect(askRow).toHaveAttribute("data-group", "stopped");
  await expect(askRow.getByTestId("open-questions")).toHaveText("2 questions");
  await expect(askRow.getByTestId("unread-dot")).toBeVisible();
  const askKey = (await askRow.getAttribute("data-row"))!.split(":")[0]!;

  // The other project's message arrives live (the cross-project stream on /ws), no reload.
  tk(other, "say", said, "--session", `${SESSION}-other`, "Deployed to **staging**; nothing for you to do.");
  const sayRow = page.getByTestId("inbox-row").filter({ hasText: "Inbox: staging deploy" });
  await expect(sayRow).toHaveCount(1, { timeout: 20_000 });
  await expect(sayRow).toHaveAttribute("data-group", "new");
  const otherKey = (await sayRow.getAttribute("data-row"))!.split(":")[0]!;
  expect(otherKey).not.toBe(askKey);

  // The project filter narrows (and is the address); back to all.
  await page.getByTestId("project-filter").selectOption(otherKey);
  await expect(page).toHaveURL(new RegExp(`/p/${otherKey}/inbox`));
  await expect(page.getByTestId("inbox-row").filter({ hasText: "Inbox: staging deploy" })).toHaveCount(1);
  await expect(page.getByTestId("inbox-row").filter({ hasText: "Inbox: pick the storage" })).toHaveCount(0);
  await page.getByTestId("project-filter").selectOption("");
  await expect(page).toHaveURL(/\/inbox$/);

  // Open the asking task: the agent's markdown and two cards.
  await page.getByTestId("inbox-row").filter({ hasText: "Inbox: pick the storage" }).click();
  const thread = page.getByTestId("inbox-thread");
  await expect(thread.getByText("Two decisions before I write the schema.")).toBeVisible();
  const cards = thread.getByTestId("question-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0).getByText("Question 1 of 2")).toBeVisible();
  await expect(cards.nth(0).locator('[data-question-tag="stop"]')).toHaveText("Stopped");
  await expect(cards.nth(0).locator('[data-question-tag="rec"]')).toHaveText("Recommended");
  await expect(cards.nth(1).locator('[data-question-tag="hold"]')).toHaveText("Holds up");
  await expect(page.getByTestId("inbox-row").filter({ hasText: "Inbox: pick the storage" }).getByTestId("unread-dot")).toHaveCount(0);
  await shot(page, "inbox-thread");

  // Answer both and add a note: one Send.
  await cards.nth(0).getByRole("button", { name: "Accept recommended" }).click();
  await expect(cards.nth(0).getByRole("radio", { name: /SQLite/ })).toBeChecked();
  await cards.nth(1).getByRole("checkbox", { name: /Web/ }).check();
  await thread.getByRole("textbox", { name: "reply" }).fill("Go ahead with both.");
  await shot(page, "inbox-answering");
  await thread.getByRole("button", { name: /Send/ }).click();
  await expect(page.getByText(`Sent to the agent · ${asked}`)).toBeVisible();
  await expect(thread.getByTestId("thread-reply")).toHaveCount(1);
  await expect(thread.getByTestId("thread-reply")).toContainText("SQLite");
  await expect(thread.getByTestId("reply-box")).toHaveCount(0);
  await expect(page.getByTestId("inbox-row").filter({ hasText: "Inbox: pick the storage" })).toHaveAttribute("data-group", "sent");
  await shot(page, "inbox-sent");

  // One reply on the record, and the asking session gets it as a delivery.
  const shown = JSON.parse(tk(root!, "messages", asked, "--json")) as { messages: { state: string; replies: unknown[] }[] };
  expect(shown.messages[0]!.state).toBe("answered");
  expect(shown.messages[0]!.replies).toHaveLength(1);
  const deliveries = JSON.parse(tk(root!, "deliveries", "--session", SESSION, "--json")) as { items: { kind: string; task: string; answer?: { questions: { key: string; answer: unknown }[]; note: string | null } }[] };
  const answer = deliveries.items.find((item) => item.kind === "answer" && item.task === asked);
  expect(answer).toBeDefined();
  expect(answer!.answer!.questions.map((question) => [question.key, question.answer])).toEqual([["q1", ["SQLite"]], ["q2", ["Web"]]]);
  expect(answer!.answer!.note).toBe("Go ahead with both.");

  // The task page shows the same conversation (Comments tab, Messages section).
  await page.goto(`/p/${askKey}/tasks/${asked}?tab=comments`);
  await expect(page.getByTestId("task-messages")).toBeVisible();
  await expect(page.getByTestId("task-messages").getByTestId("question-card")).toHaveCount(2);
  await expect(page.getByTestId("task-messages").getByTestId("thread-reply")).toContainText("SQLite");
  await shot(page, "task-messages");
});
