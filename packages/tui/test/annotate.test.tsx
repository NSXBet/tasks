import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { taskStoreCommentStore, type ReviewThread } from "@tasks/review";
import { pendingAgentDeliveries } from "@tasks/surface";
import { App } from "../src/app/App.js";
import { openTuiStore, type TuiStore } from "../src/store.js";
import { cleanupFixtures, gitIn, repoWithIssue, repoWithWork, slotsFor, tk, write } from "./fixtures.js";
import { waitForFramePredicate, waitForFrameText } from "./wait.js";
import { formatPrompt, type Delivery } from "../../../plugins/claude/hooks/deliver.js";

afterEach(cleanupFixtures);

const DESCRIPTION = [
  "# Login plan",
  "",
  "Ship the **login page** by Friday, and make sure the `legacy` path is gone before the release goes out to everyone who asked.",
  "",
  "- first step with a [link](http://x.y)",
  "- second step",
  "",
  "```ts",
  "const answer = 42;",
  "```",
].join("\n");

type Setup = Awaited<ReturnType<typeof testRender>>;

const render = async (store: TuiStore, id: string, size: { width: number; height: number }, path: string | null = null): Promise<Setup> =>
  testRender(
    <App store={store} actor="tester" onQuit={() => {}} boot={slotsFor({ view: "annotate", reviewId: id, targetId: id, annotate: { issueId: id, path } })} />,
    { ...size, useThread: false },
  );

const boot = async (description = DESCRIPTION, size = { width: 100, height: 32 }) => {
  const { repo, id } = repoWithIssue();
  tk(repo, "update", id, "--description", description);
  const store = await openTuiStore(repo);
  const setup = await render(store, id, size);
  await waitForFrameText(setup, "Login plan", 12000);
  return { repo, id, store, setup };
};

/** Press keys one at a time, a frame apart (handlers re-bind after each render). */
const press = async (setup: Setup, keys: string): Promise<void> => {
  for (const key of keys) {
    await setup.mockInput.pressKey(key);
    await Bun.sleep(40);
  }
};

const threadsOf = async (store: TuiStore, id: string): Promise<readonly ReviewThread[]> => (await taskStoreCommentStore(store.surface.store).listThreads(id)).threads;

const waitThreads = async (store: TuiStore, id: string, count: number): Promise<readonly ReviewThread[]> => {
  const deadline = performance.now() + 8000;
  for (;;) {
    const threads = (await threadsOf(store, id)).filter((thread) => thread.status !== "dismissed");
    if (threads.length >= count) return threads;
    if (performance.now() > deadline) throw new Error(`expected ${count} threads, have ${threads.length}`);
    await Bun.sleep(75);
  }
};

const comment = async (setup: Setup, text: string): Promise<void> => {
  await waitForFrameText(setup, "enter save", 6000);
  await Bun.sleep(150);
  await setup.mockInput.typeText(text);
  setup.mockInput.pressEnter();
};

describe("tui annotator", () => {
  test("renders blocks with hidden markers, code beside a bar with its language, the key bar", async () => {
    const { id, store, setup } = await boot();
    try {
      const frame = setup.captureCharFrame();
      expect(frame).toContain(`${id} / `);
      expect(frame).toContain("▌ Login plan");
      expect(frame).not.toContain("# Login");
      expect(frame).toContain("Ship the login page by Friday");
      expect(frame).not.toContain("**");
      expect(frame).toContain("• first step with a link");
      expect(frame).toMatch(/▐ const answer = 42;\s+ts/);
      expect(frame).toContain("j/k block");
      expect(frame).not.toContain("NOTES ·"); // the rail stays away until there is a note
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 30000);

  test("v + motions select across a wrap; c saves a comment whose anchor is the source range; the rail shows it", async () => {
    const { id, store, setup } = await boot(DESCRIPTION, { width: 70, height: 30 });
    try {
      // Block 1 (the paragraph): i puts the cursor on "Ship", two words on is "login", v anchors there.
      await press(setup, "jiwwv");
      await waitForFrameText(setup, "VISUAL", 4000);
      // Extend 9 words: across the row the paragraph wraps at.
      await press(setup, "wwwwwwwwwe");
      await press(setup, "c");
      await comment(setup, "Which page?");
      const threads = await waitThreads(store, id, 1);
      const thread = threads[0]!;
      expect(thread.filePath).toBe("tk:description");
      expect(thread.anchor?.kind).toBe("comment");
      expect(thread.anchor?.quote).toBe("login page** by Friday, and make sure the `legacy");
      expect(thread.anchor?.prefix).toBe("# Login plan\n\nShip the **");
      expect(thread.anchor?.source?.version).toMatch(/^[0-9a-f]{40}$/);
      expect(thread.line).toBe(3);
      expect(thread.comments[0]?.body).toContain("Which page?");
      const frame = await waitForFrameText(setup, "NOTES · 1 · 1 new", 6000);
      expect(frame).toContain("✎ 1 · L3 · ● new"); // a narrow rail drops the kind's name
      expect(frame).toContain("Which page?");
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 40000);

  test("a / d / c on blocks and selections create the three kinds; x clears the block's notes", async () => {
    const { id, store, setup } = await boot();
    try {
      // Block-level: looks good on the list (block 2).
      await press(setup, "jja");
      let threads = await waitThreads(store, id, 1);
      expect(threads[0]!.anchor).toMatchObject({ kind: "looks_good", quote: "- first step with a [link](http://x.y)\n- second step" });
      expect(threads[0]!.comments[0]!.body).toContain("Looks good.");
      // Selection: delete "Ship the" (v e w e d) on the paragraph.
      await press(setup, "kvwe");
      await press(setup, "d");
      threads = await waitThreads(store, id, 2);
      expect(threads.find((thread) => thread.anchor?.kind === "delete")?.anchor?.quote).toBe("Ship the");
      // Block-level comment on the heading.
      await press(setup, "\u001b"); // back from the cursor to blocks
      await press(setup, "kc");
      await comment(setup, "Rename it");
      threads = await waitThreads(store, id, 3);
      expect(threads.find((thread) => thread.anchor?.kind === "comment")?.anchor?.quote).toBe("# Login plan");
      await waitForFrameText(setup, "NOTES · 3", 6000);
      // x on the list block dismisses its note.
      await press(setup, "jjx");
      await waitForFrameText(setup, "NOTES · 2", 6000);
      expect((await threadsOf(store, id)).find((thread) => thread.anchor?.kind === "looks_good")?.status).toBe("dismissed");
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 40000);

  test("a reload re-finds notes by their quote; a note whose text is gone is kept as outdated", async () => {
    const { repo, id, store, setup } = await boot();
    try {
      await press(setup, "jiwwve"); // "login"
      await press(setup, "c");
      await comment(setup, "which login?");
      await waitForFrameText(setup, "L3 · ● new", 6000);
      // Insert a paragraph above: the note moves with its text.
      tk(repo, "update", id, "--description", DESCRIPTION.replace("# Login plan\n", "# Login plan\n\nA new intro paragraph.\n"));
      const moved = await waitForFrameText(setup, "L5 · ● new", 12000);
      expect(moved).toContain("A new intro paragraph.");
      expect(moved).toContain("“login”");
      // Remove the quoted word: outdated, still listed.
      tk(repo, "update", id, "--description", DESCRIPTION.replace("**login page**", "**signin page**"));
      const outdated = await waitForFrameText(setup, "⚠ outdated", 12000);
      expect(outdated).toContain("1 outdated");
      expect((await threadsOf(store, id))[0]!.status).toBe("open");
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 40000);

  test("mouse drag selects; the toolbar's c comments the dragged text", async () => {
    const { id, store, setup } = await boot();
    try {
      const frame = setup.captureCharFrame();
      const lines = frame.split("\n");
      const row = lines.findIndex((line) => line.includes("Ship the login page"));
      const col = lines[row]!.indexOf("login");
      await setup.mockMouse.drag(col, row, col + "login page".length - 1, row);
      await waitForFrameText(setup, "TOOLBAR", 4000);
      await press(setup, "c");
      await comment(setup, "dragged");
      const threads = await waitThreads(store, id, 1);
      expect(threads[0]!.anchor?.quote).toBe("login page");
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 40000);

  test("/ searches the text as shown; n moves to the next match", async () => {
    const { store, setup } = await boot();
    try {
      await press(setup, "/");
      await Bun.sleep(150);
      await setup.mockInput.typeText("step");
      await waitForFrameText(setup, "1/2", 4000);
      setup.mockInput.pressEnter();
      await Bun.sleep(100);
      await press(setup, "n");
      await waitForFramePredicate(setup, (frame) => frame.includes("CURSOR"), 4000);
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 30000);

  test("E sends new notes (review.send); the Claude Code wake delivers them as numbered feedback", async () => {
    const { repo, id, worktree } = repoWithWork();
    write(worktree, "docs/plan.md", "# Plan\n\nShip the login page by Friday.\n\nDrop the `legacy` path.\n");
    gitIn(worktree, "add", ".");
    gitIn(worktree, "commit", "-q", "-m", "plan");
    tk(repo, "finish", id, "--session", "sess-1");
    const store = await openTuiStore(repo);
    const setup = await render(store, id, { width: 100, height: 30 }, "docs/plan.md");
    try {
      await waitForFrameText(setup, "Ship the login page", 12000);
      await press(setup, "jiwwve"); // "login"
      await press(setup, "lllll"); // "login page"
      await press(setup, "c");
      await comment(setup, "Which page?");
      await waitThreads(store, id, 1);
      await press(setup, "jd"); // block 2: remove the legacy line
      await waitThreads(store, id, 2);
      await waitForFrameText(setup, "2 new", 6000);
      await press(setup, "E");
      // Both notes turn ✓ sent in the rail (the toast may already have given way to the event toasts).
      await waitForFramePredicate(setup, (frame) => frame.split("✓ sent").length === 3, 8000);
      const pending = await pendingAgentDeliveries(store.surface.store.tasksDir, "sess-1");
      const items = pending.items.map((item) => ({ ...item, project: { key: "p", path: repo } })) as unknown as Delivery[];
      const prompt = formatPrompt(items, "sess-1", repo);
      expect(prompt).toContain(
        "# Annotations on docs/plan.md\n\n"
        + "## Annotation 1 (line 3)\nComment on: \"login page\"\n> Which page?\n\n"
        + "## Annotation 2 (line 5)\nRemove this:\n```\nDrop the `legacy` path.\n```\n> I don't want this.",
      );
      // E again: nothing new; R resends all.
      await Bun.sleep(600); // let the send's event toasts pass
      await press(setup, "E");
      await waitForFrameText(setup, "nothing new to send", 6000);
      await press(setup, "R");
      const deadline = performance.now() + 8000;
      while ((await pendingAgentDeliveries(store.surface.store.tasksDir, "sess-1")).items.length < 4) {
        if (performance.now() > deadline) throw new Error("R did not resend both notes");
        await Bun.sleep(100);
      }
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 60000);
});
