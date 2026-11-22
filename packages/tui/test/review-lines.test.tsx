import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { createHunkDiffFilesFromPatch } from "@tasks/review/opentui";
import { taskStoreCommentStore, type ReviewThread } from "@tasks/review";
import { diffFeedback } from "@tasks/review/annotate";
import { waitForFramePredicate, waitForFrameText } from "./wait.js";
import { App } from "../src/app/App.js";
import { openTuiStore, type TuiStore } from "../src/store.js";
import type { BootSlots } from "../src/app/routes.js";
import { changeNote, diffLines, fileNote, hunkStart, lineNote, moveCursor, placeDiffNote, selectHunk, selectionOf, settle, switchSide } from "../src/review/lines.js";

const PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,4 +1,5 @@",
  " one",
  "-two",
  "+TWO",
  "+TWO_B",
  " three",
  " four",
  "@@ -20,2 +21,2 @@",
  " x",
  "-old",
  "+new",
  "",
].join("\n");

const file = () => createHunkDiffFilesFromPatch(PATCH, "t")[0]!;

describe("diff lines (plannotator-tui patch.rs)", () => {
  test("numbers every line on its side; hunks are told apart", () => {
    const lines = diffLines(file());
    expect(lines.map((line) => [line.kind, line.old ?? null, line.new ?? null, line.hunk])).toEqual([
      ["context", 1, 1, 0], ["del", 2, null, 0], ["add", null, 2, 0], ["add", null, 3, 0], ["context", 3, 4, 0], ["context", 4, 5, 0],
      ["context", 20, 21, 1], ["del", 21, null, 1], ["add", null, 22, 1],
    ]);
  });

  test("the cursor walks one side; switching sides lands on the nearest line that has it", () => {
    const lines = diffLines(file());
    let cursor = { side: "new" as const, index: 0, anchor: null };
    cursor = moveCursor(lines, cursor, 1);
    expect(lines[cursor.index]!.new).toBe(2); // the deleted line is skipped on the new side
    const old = switchSide(lines, cursor);
    expect(old.side).toBe("old");
    expect(lines[old.index]!.old).toBeDefined();
    expect(settle(lines, { side: "old", index: 2, anchor: null })?.side).toBe("new"); // an added line has no old side
    expect(hunkStart(lines, 1)?.index).toBe(6);
  });

  test("a selection is the lines of one side: quote, range and two lines of context", () => {
    const lines = diffLines(file());
    const picked = selectionOf(lines, { side: "new", index: 3, anchor: 2 })!;
    expect(picked).toMatchObject({ side: "new", from: 2, to: 3, text: "TWO\nTWO_B", before: ["one"], after: ["three", "four"] });
    const old = selectionOf(lines, selectHunk(lines, { side: "old", index: 1, anchor: null }))!;
    expect(old).toMatchObject({ side: "old", from: 1, to: 4 });
    const note = lineNote("src/a.ts", picked, "comment", "why two?");
    expect(note).toMatchObject({ filePath: "src/a.ts", line: 2, endLine: 3, side: "new", body: "why two?" });
    expect(note.anchor).toMatchObject({ kind: "comment", quote: "TWO\nTWO_B", prefix: "one", suffix: "three\nfour" });
    expect(fileNote("src/a.ts", "comment", "x").anchor.scope).toBe("file");
    expect(changeNote("comment", "x").anchor.scope).toBe("change");
  });

  test("a stored note is re-found by its quote: here, moved, outdated", () => {
    const lines = diffLines(file());
    const picked = selectionOf(lines, { side: "new", index: 3, anchor: 2 })!;
    const input = lineNote("src/a.ts", picked, "comment", "why");
    const thread = { id: "t", ...input, anchor: input.anchor, resolved: false, status: "open", comments: [], } as unknown as ReviewThread;
    expect(placeDiffNote(lines, thread).state).toBe("here");
    expect(placeDiffNote(lines, { ...thread, line: 9, endLine: 10 } as ReviewThread)).toMatchObject({ state: "moved", range: { from: 2, to: 3 } });
    expect(placeDiffNote(lines, { ...thread, anchor: { ...thread.anchor!, quote: "gone" } } as ReviewThread).state).toBe("outdated");
  });

  test("diff feedback is Plannotator's code-review export: global comments, file comment, line notes with their code", () => {
    const text = diffFeedback("the changes of tk-1", [
      { kind: "comment", scope: "line", path: "src/b.ts", side: "new", line: 12, endLine: 14, quote: "a\nb\nc", body: "Missing check." },
      { kind: "delete", scope: "line", path: "src/a.ts", side: "old", line: 7, endLine: 7, quote: "old()", body: "" },
      { kind: "comment", scope: "file", path: "src/a.ts", side: "new", line: null, endLine: null, quote: "", body: "Split this file." },
      { kind: "comment", scope: "change", path: "tk:change", side: "new", line: null, endLine: null, quote: "", body: "Two PRs, please." },
      { kind: "looks_good", scope: "line", path: "src/a.ts", side: "new", line: 3, endLine: 3, quote: "ok", body: "Looks good." },
    ]);
    expect(text).toBe([
      "# Code Review Feedback", "", "**Diff:** the changes of tk-1", "",
      "## Global comments", "", "Two PRs, please.", "",
      "## src/a.ts", "", "### File Comment", "Split this file.", "",
      "### Line 3 (new)", "Looks good.", "", "**Highlighted text:**", "```", "ok", "```", "",
      "### Line 7 (old)", "I don't want this.", "", "**Remove this:**", "```", "old()", "```", "",
      "## src/b.ts", "", "### Lines 12-14 (new)", "Missing check.", "", "**Highlighted text:**", "```", "a\nb\nc", "```", "",
    ].join("\n"));
  });
});

const slotsFor = (overrides: Partial<BootSlots>): BootSlots => ({
  view: "list", detailId: null, helpOpen: false, modalId: null, diffOpen: false, reviewId: null, graphId: null,
  composer: { mode: "closed", forId: null, initial: "", confirm: null, review: null }, targetId: null, ...overrides,
});

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) {
    try { rmSync(dirs.pop()!, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});
const decode = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes ?? new Uint8Array());
const tk = (repo: string, ...args: readonly string[]): string => {
  const result = Bun.spawnSync([process.execPath, executable, "-C", repo, ...args, "--json"], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`tk ${args.join(" ")} failed: ${decode(result.stderr)}`);
  return decode(result.stdout);
};
const gitIn = (dir: string, ...args: readonly string[]): void => {
  const result = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@e", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${decode(result.stderr)}`);
};
const write = (dir: string, path: string, text: string): void => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};

/** A task whose branch rewrites line 3 of a 6-line file: `-OLD_C` / `+NEW_C`. */
const repoWithChange = (): { readonly repo: string; readonly id: string } => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "tk-tui-lines-")));
  dirs.push(repo);
  gitIn(repo, "init", "-q", "-b", "main");
  write(repo, "src/a.ts", "const a1 = 1;\nconst a2 = 2;\nOLD_C;\nconst a4 = 4;\nconst a5 = 5;\nconst a6 = 6;\n");
  write(repo, "src/z.ts", "export const z = 1;\n");
  gitIn(repo, "add", ".");
  gitIn(repo, "commit", "-q", "-m", "init");
  tk(repo, "init", "--prefix", "tk");
  const id = (JSON.parse(tk(repo, "create", "line notes")) as { id: string }).id;
  tk(repo, "work", id);
  const worktree = (JSON.parse(tk(repo, "show", id)) as ReadonlyArray<Record<string, unknown>>)[0]!["worktree"] as string;
  write(worktree, "src/a.ts", "const a1 = 1;\nconst a2 = 2;\nNEW_C;\nconst a4 = 4;\nconst a5 = 5;\nconst a6 = 6;\n");
  gitIn(worktree, "commit", "-q", "-am", "rewrite c");
  return { repo, id };
};

type Setup = Awaited<ReturnType<typeof testRender>>;
const press = async (setup: Setup, keys: string): Promise<void> => {
  for (const key of keys) {
    await setup.mockInput.pressKey(key);
    await Bun.sleep(60);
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

const boot = async () => {
  const { repo, id } = repoWithChange();
  const store = await openTuiStore(repo);
  const setup = await testRender(<App store={store} actor="tester" onQuit={() => {}} boot={slotsFor({ view: "diff", reviewId: id, targetId: id })} />, { width: 180, height: 40, useThread: false });
  await waitForFramePredicate(setup, (value) => value.includes("NEW_C") && value.includes("OLD_C"), 15000);
  return { repo, id, store, setup };
};

describe("tui diff review line notes", () => {
  test("i enters the line cursor; v and j select lines; a / d / c make notes anchored to file, side and lines", async () => {
    const { id, store, setup } = await boot();
    try {
      await press(setup, "ji"); // hunk 0, then the cursor on its first line
      const entered = await waitForFramePredicate(setup, (value) => /· line new \d+/.test(value), 6000);
      expect(entered).toContain("· line new 1");
      await press(setup, "jj"); // down to NEW_C (new line 3)
      await press(setup, "a"); // looks good on the line
      let threads = await waitThreads(store, id, 1);
      expect(threads[0]).toMatchObject({ filePath: "src/a.ts", line: 3, side: "new" });
      expect(threads[0]!.anchor).toMatchObject({ kind: "looks_good", quote: "NEW_C;" });
      // h flips to the old side: line 3 there is the deleted OLD_C; d marks it for removal.
      await press(setup, "hd");
      threads = await waitThreads(store, id, 2);
      expect(threads.find((thread) => thread.side === "old")).toMatchObject({ filePath: "src/a.ts", line: 3 });
      expect(threads.find((thread) => thread.side === "old")!.anchor).toMatchObject({ kind: "delete", quote: "OLD_C;" });
      // l back to the new side; v then j extends over two lines; c opens the composer.
      await press(setup, "lvj");
      await waitForFrameText(setup, "· 2 lines new 3–4", 6000);
      await press(setup, "c");
      await waitForFrameText(setup, "comment on", 6000);
      await Bun.sleep(150);
      await setup.mockInput.typeText("why rewrite this?");
      setup.mockInput.pressEnter();
      threads = await waitThreads(store, id, 3);
      const note = threads.find((thread) => thread.anchor?.kind === "comment")!;
      expect(note).toMatchObject({ filePath: "src/a.ts", line: 3, endLine: 4, side: "new" });
      expect(note.anchor).toMatchObject({ quote: "NEW_C;\nconst a4 = 4;", prefix: "const a1 = 1;\nconst a2 = 2;", suffix: "const a5 = 5;\nconst a6 = 6;" });
      expect(note.comments[0]!.body).toContain("why rewrite this?");
      // The notes rail names the side and lines.
      const rail = await waitForFramePredicate(setup, (value) => value.includes("src/a.ts:3-4 new"), 6000);
      expect(rail).toContain("tester: why rewrite this?");
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 60000);

  test("C notes the file, N the whole change; E sends the new notes through review.send", async () => {
    const { id, store, setup } = await boot();
    try {
      await press(setup, "C");
      await waitForFrameText(setup, "comment on", 6000);
      await Bun.sleep(150);
      await setup.mockInput.typeText("split this file");
      setup.mockInput.pressEnter();
      await waitThreads(store, id, 1);
      await waitForFramePredicate(setup, (value) => value.includes("tester: split this file") && !value.includes("review comment tk-"), 6000);
      await press(setup, "N");
      await waitForFrameText(setup, "comment on", 6000);
      await Bun.sleep(150);
      await setup.mockInput.typeText("two PRs please");
      setup.mockInput.pressEnter();
      const threads = await waitThreads(store, id, 2);
      expect(threads.find((thread) => thread.anchor?.scope === "file")).toMatchObject({ filePath: "src/a.ts" });
      expect(threads.find((thread) => thread.anchor?.scope === "change")).toMatchObject({ filePath: "tk:change" });
      await press(setup, "jiE");
      const deadline = performance.now() + 10000;
      while (!(await threadsOf(store, id)).every((thread) => thread.status === "sent")) {
        if (performance.now() > deadline) throw new Error("the notes were not sent");
        await Bun.sleep(100);
      }
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 60000);

  test("a mouse drag over rows selects those lines; a click moves the cursor; split rows pick the side under the pointer", async () => {
    const { id, store, setup } = await boot();
    try {
      const where = (text: string): { col: number; row: number } => {
        const lines = setup.captureCharFrame().split("\n");
        const row = lines.findIndex((line) => line.includes(text));
        return { row, col: lines[row]!.indexOf(text) };
      };
      const from = where("NEW_C;");
      const to = where("const a5 = 5;");
      await setup.mockMouse.drag(from.col, from.row, to.col + 2, to.row);
      await waitForFrameText(setup, "· 3 lines new 3–5", 6000);
      await press(setup, "d");
      const threads = await waitThreads(store, id, 1);
      expect(threads[0]).toMatchObject({ filePath: "src/a.ts", line: 3, endLine: 5, side: "new" });
      expect(threads[0]!.anchor).toMatchObject({ kind: "delete", quote: "NEW_C;\nconst a4 = 4;\nconst a5 = 5;" });
      // A click is just the cursor: no selection.
      const click = where("const a2 = 2;");
      await setup.mockMouse.click(click.col + 3, click.row);
      await waitForFrameText(setup, "· line new 2", 6000);
      // Split layout: the left half is the old side, the right half the new.
      await press(setup, "2");
      await Bun.sleep(300);
      const old = where("OLD_C;");
      await setup.mockMouse.click(old.col + 1, old.row);
      await waitForFrameText(setup, "· line old 3", 6000);
      const fresh = where("NEW_C;");
      await setup.mockMouse.click(fresh.col + 1, fresh.row);
      await waitForFrameText(setup, "· line new 3", 6000);
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 60000);

  test("m marks the file viewed", async () => {
    const { store, setup } = await boot();
    try {
      await press(setup, "m");
      const frame = await waitForFramePredicate(setup, (value) => value.includes("✓ viewed 1/"), 6000);
      expect(frame).toContain("✓ viewed 1/1");
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 40000);
});
