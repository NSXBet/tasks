import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { Issue, IssueBlobAttachment } from "@tasks/domain";
import { App } from "../src/app/App.js";
import { openTuiStore } from "../src/store.js";
import { bundleTasks, filteredTasks, lacksEvidence, nextToReview, reviewTally, stepTask, tallyLine } from "../src/app/review-filter.js";
import { filterLabels, rowMarks } from "../src/app/tasklist.js";
import { NO_EVIDENCE_LINE, evidenceLabel, stripWindow } from "../src/app/task.js";
import { cleanupFixtures, repoWithWork, scratchDir, slotsFor, tk, write } from "./fixtures.js";
import { waitForFramePredicate, waitForFrameText } from "./wait.js";

afterEach(cleanupFixtures);

/** A 1×1 PNG. */
const PNG_1X1 = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (char) => char.charCodeAt(0));

const blob = (id: string, name = `${id}.png`, kind?: string): IssueBlobAttachment =>
  ({ kind: "evidence", id, name, mime: "image/png", size: 1, sha256: "0", metadata: kind === undefined ? {} : { evidence_kind: kind }, wireUnknown: {} }) as unknown as IssueBlobAttachment;

const issue = (id: string, status: string, attachments: readonly IssueBlobAttachment[] = []): Issue =>
  ({ id, status, title: id, attachments }) as unknown as Issue;

describe("review filter — list logic (R78–R82, R87, R92)", () => {
  const board = [issue("w1", "open"), issue("a", "ready-to-review", [blob("ev-1")]), issue("b", "approved"), issue("c", "ready-to-review"), issue("x", "closed")];

  test("filteredTasks: no bundle / all → working tasks; review → the bundle in its own order, plus a shown outsider", () => {
    expect(filteredTasks(board, null, "review", "a").map((row) => row.id)).toEqual(["w1", "a", "b", "c"]);
    expect(filteredTasks(board, ["c", "a", "b"], "all", "a").map((row) => row.id)).toEqual(["w1", "a", "b", "c"]);
    expect(filteredTasks(board, ["c", "a", "b"], "review", "a").map((row) => row.id)).toEqual(["c", "a", "b"]);
    // A closed bundle task is still the bundle's; an unknown id is skipped.
    expect(bundleTasks(board, ["x", "ghost", "a"]).map((row) => row.id)).toEqual(["x", "a"]);
    expect(filteredTasks(board, ["c", "a"], "review", "w1").map((row) => row.id)).toEqual(["c", "a", "w1"]);
  });

  test("reviewTally counts approved / rejected / left over the bundle only", () => {
    const tally = reviewTally([...board, issue("r", "rejected")], ["a", "b", "c", "r"]);
    expect(tally).toEqual({ total: 4, approved: 1, rejected: 1, left: 2 });
    expect(tallyLine(tally)).toBe("✓ 1 · ✗ 1 · 2 left");
  });

  test("stepTask wraps both ways over the given list", () => {
    const rows = filteredTasks(board, ["c", "a", "b"], "review", "a");
    expect(stepTask(rows, "b", 1)).toBe("c");
    expect(stepTask(rows, "c", -1)).toBe("b");
    expect(stepTask([rows[0]!], "c", 1)).toBeNull();
  });

  test("nextToReview: the next task still waiting for a verdict, wrapping; null when none is left", () => {
    const rows = filteredTasks(board, ["c", "a", "b"], "review", "a");
    // b is approved: from a the walk wraps past it to c.
    expect(nextToReview(rows, "a", true)).toBe("c");
    expect(nextToReview(rows, "c", true)).toBe("a");
    expect(nextToReview([issue("a", "ready-to-review"), issue("b", "approved"), issue("r", "rejected")], "a", true)).toBeNull();
    // Without the review filter only ready-to-review tasks are a next stop.
    expect(nextToReview(filteredTasks(board, null, "review", "a"), "a", false)).toBe("c");
    expect(nextToReview([issue("a", "ready-to-review"), issue("w", "open")], "a", false)).toBeNull();
  });

  test("rowMarks: ◆ only under all, the verdict, ⚠ for a bundle task with no evidence; nothing outside the bundle", () => {
    const bundle = ["a", "b", "c"];
    expect(lacksEvidence(board[1]!)).toBe(false);
    expect(rowMarks(board[1]!, bundle, "review")).toBe("");
    expect(rowMarks(board[2]!, bundle, "review")).toBe("✓ ⚠");
    expect(rowMarks(board[3]!, bundle, "review")).toBe("⚠");
    expect(rowMarks(board[1]!, bundle, "all")).toBe("◆");
    expect(rowMarks(board[2]!, bundle, "all")).toBe("◆ ✓ ⚠");
    expect(rowMarks(issue("r", "rejected", [blob("ev-2")]), ["r"], "review")).toBe("✗");
    expect(rowMarks(board[0]!, bundle, "all")).toBe("");
    expect(rowMarks(board[0]!, null, "review")).toBe("");
    expect(filterLabels(3, 7)).toEqual({ review: "Review 3", all: "All 7" });
  });

  test("evidenceLabel leads with the kind; stripWindow keeps the current entry and what fits around it", () => {
    expect(evidenceLabel(blob("ev-1", "shot.png", "before"))).toBe("before shot.png");
    expect(evidenceLabel(blob("ev-1", "shot.png"))).toBe("shot.png");
    expect(evidenceLabel(blob("ev-1", "a-very-long-screenshot-name.png", "after"), 10)).toBe("after a-very-lo…");
    const labels = ["aaaa", "bbbb", "cccc", "dddd"];
    expect(stripWindow(labels, 0, 100)).toEqual({ start: 0, end: 4 });
    // 4 + 3 + 4 = 11 cells: the current entry and one neighbour (right first).
    expect(stripWindow(labels, 1, 11)).toEqual({ start: 1, end: 3 });
    expect(stripWindow(labels, 3, 11)).toEqual({ start: 2, end: 4 });
    expect(stripWindow(labels, 2, 2)).toEqual({ start: 2, end: 3 });
    expect(stripWindow([], 0, 10)).toEqual({ start: 0, end: 0 });
  });
});

/**
 * A scratch workspace with a review bundle: `first` (worktree + one edit,
 * before/after PNG evidence), `second` (one PNG), `third` (no evidence), all
 * ready-to-review, plus one open task outside the bundle.
 */
const bundleRepo = (): { readonly repo: string; readonly first: string; readonly second: string; readonly third: string; readonly other: string } => {
  const { repo, id: first, worktree } = repoWithWork();
  write(worktree, "src/a.ts", "export const a = 2; // EDIT_A\n");
  const shots = scratchDir("tk-tui-review-filter-");
  write(shots, "before.png", PNG_1X1);
  write(shots, "after.png", PNG_1X1);
  tk(repo, "update", first, "--title", "first task");
  tk(repo, "attach", first, "--evidence", `${shots}/before.png`, "--kind", "before");
  tk(repo, "attach", first, "--evidence", `${shots}/after.png`, "--kind", "after");
  const second = (JSON.parse(tk(repo, "create", "second task")) as { id: string }).id;
  tk(repo, "attach", second, "--evidence", `${shots}/before.png`);
  const third = (JSON.parse(tk(repo, "create", "third task")) as { id: string }).id;
  const other = (JSON.parse(tk(repo, "create", "outside task")) as { id: string }).id;
  for (const id of [first, second, third]) tk(repo, "update", id, "--status", "ready-to-review");
  return { repo, first, second, third, other };
};

const renderBundle = async (repo: string, ids: readonly string[] | null, shown: string, width = 150) => {
  const store = await openTuiStore(repo);
  const setup = await testRender(
    <App store={store} actor="tester" onQuit={() => {}} boot={slotsFor({ view: "task", detailId: shown, targetId: shown, reviewFilter: ids })} />,
    { width, height: 44, useThread: false },
  );
  return { store, setup };
};

/** The TASKS column rows (`▎● title` / ` ● title`), in screen order, as `title + marks`. */
const taskRows = (frame: string): readonly string[] =>
  frame.split("\n").flatMap((line) => {
    const match = /[▎ ]● ((?:first|second|third|outside) task[^│]*)│/.exec(line);
    return match === null ? [] : [match[1]!.replace(/\s+/g, " ").trim()];
  });

const header = (frame: string, id: string): boolean => frame.includes(`${id} · `);

describe("tui review filter on the TASKS column (R79–R82, R87, R92)", () => {
  test("opens on Review: only the bundle in its order, tallies, ⚠ on the task with no evidence; F flips to All and back", async () => {
    const { repo, first, second, third } = bundleRepo();
    // The bundle's order is not the board's.
    const { store, setup } = await renderBundle(repo, [second, third, first], second);
    try {
      const review = await waitForFramePredicate(setup, (frame) => frame.includes("▸Review 3") && taskRows(frame).length === 3, 12000);
      expect(review).toContain("▸Review 3 │ All 4");
      expect(review).toContain("✓ 0 · ✗ 0 · 3 left");
      expect(taskRows(review)).toEqual(["second task", "third task ⚠", "first task"]);
      expect(review).toContain("[ ] task · F filter");

      await setup.mockInput.pressKey("F");
      const all = await waitForFramePredicate(setup, (frame) => frame.includes("▸All 4") && taskRows(frame).length === 4, 6000);
      expect(all).not.toContain("left");
      const rows = taskRows(all);
      expect(rows).toContain("outside task");
      expect(rows).toContain("first task ◆");
      expect(rows).toContain("second task ◆");
      expect(rows).toContain("third task ◆ ⚠");

      await setup.mockInput.pressKey("F");
      await waitForFramePredicate(setup, (frame) => frame.includes("▸Review 3") && taskRows(frame).length === 3, 6000);
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 40000);

  test("] / [ walk the filtered list; A approves and advances with the tallies; X rejects and stays", async () => {
    const { repo, first, second, third } = bundleRepo();
    const { store, setup } = await renderBundle(repo, [first, second, third], first);
    try {
      await waitForFramePredicate(setup, (frame) => header(frame, first) && taskRows(frame).length === 3, 12000);
      // `[` from the first row wraps to the last bundle task, never to the outside one.
      await setup.mockInput.pressKey("[");
      await waitForFramePredicate(setup, (frame) => header(frame, third), 6000);
      await setup.mockInput.pressKey("]");
      await waitForFramePredicate(setup, (frame) => header(frame, first), 6000);

      await setup.mockInput.pressKey("A");
      const approved = await waitForFramePredicate(setup, (frame) => header(frame, second) && frame.includes("✓ 1 · ✗ 0 · 2 left"), 8000);
      expect(taskRows(approved)).toEqual(["first task ✓", "second task", "third task ⚠"]);
      expect(JSON.parse(tk(repo, "show", first))[0].status).toBe("approved");

      await setup.mockInput.pressKey("X");
      const rejected = await waitForFramePredicate(setup, (frame) => frame.includes("✓ 1 · ✗ 1 · 1 left"), 8000);
      expect(header(rejected, second)).toBe(true);
      expect(taskRows(rejected)).toEqual(["first task ✓", "second task ✗", "third task ⚠"]);
      expect(JSON.parse(tk(repo, "show", second))[0].status).toBe("rejected");

      // Approving the last one left: nothing to advance to — the view stays put.
      await setup.mockInput.pressKey("]");
      await waitForFramePredicate(setup, (frame) => header(frame, third), 6000);
      await setup.mockInput.pressKey("A");
      const done = await waitForFramePredicate(setup, (frame) => frame.includes("✓ 2 · ✗ 1 · 0 left"), 8000);
      expect(header(done, third)).toBe(true);
      expect(taskRows(done)).toEqual(["first task ✓", "second task ✗", "third task ✓ ⚠"]);
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 40000);

  test("no bundle → the plain TASKS column: no filter row, no marks, F does nothing", async () => {
    const { repo, first } = bundleRepo();
    const { store, setup } = await renderBundle(repo, null, first);
    try {
      const frame = await waitForFramePredicate(setup, (value) => taskRows(value).length === 4, 12000);
      expect(frame).not.toContain("Review ");
      expect(frame).not.toContain(" left");
      expect(frame).toContain("[ ] switch task");
      expect(taskRows(frame).every((row) => /^(first|second|third|outside) task$/.test(row))).toBe(true);
      await setup.mockInput.pressKey("F");
      await Bun.sleep(200);
      expect(setup.captureCharFrame()).not.toContain("Review ");
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 40000);

  test("at 80 columns the hidden TASKS column leaves a REVIEW i/n tallies line; A still advances", async () => {
    const { repo, first, second, third } = bundleRepo();
    const { store, setup } = await renderBundle(repo, [first, second, third], first, 80);
    try {
      const narrow = await waitForFrameText(setup, "REVIEW 1/3 · ✓ 0 · ✗ 0 · 3 left", 12000);
      expect(narrow).not.toContain("TASKS");
      expect(narrow).not.toContain("SESSIONS │");
      expect(narrow).toContain("[ worktree ");
      expect(narrow).toContain("EVIDENCE · 2 │ DIFF");
      await setup.mockInput.pressKey("A");
      await waitForFramePredicate(setup, (frame) => header(frame, second) && frame.includes("REVIEW 2/3 · ✓ 1 · ✗ 0 · 2 left"), 8000);
      await setup.mockInput.pressKey("F");
      await waitForFrameText(setup, "ALL · bundle of 3", 6000);
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 40000);
});

describe("tui task view main-column tabs (R83–R88)", () => {
  test("opens on Evidence: kind labels, h / l switch the image, c comments at evidence:<id>; no evidence → the warning", async () => {
    const { repo, first, second, third } = bundleRepo();
    const { store, setup } = await renderBundle(repo, [first, second, third], first);
    try {
      const evidence = await waitForFramePredicate(setup, (frame) => /▣ evidence:ev-[a-z0-9]{6} · before\.png · 💬 0/.test(frame) && frame.includes("DIFF · 1 file"), 12000);
      expect(evidence).toContain("EVIDENCE · 2 │ DIFF · 1 file │ COMMENTS · 0");
      expect(evidence).toContain("before before.png │ after after.png");
      expect(evidence).toContain("1 / 2");
      expect(evidence).toContain("A ✓ approve → next · X ✕ reject");
      expect(evidence).toContain("h/l image");
      expect(evidence).not.toContain(NO_EVIDENCE_LINE);

      await setup.mockInput.pressKey("l");
      const after = await waitForFramePredicate(setup, (frame) => /▣ evidence:ev-[a-z0-9]{6} · after\.png/.test(frame) && frame.includes("2 / 2"), 6000);
      expect(header(after, first)).toBe(true);
      // `l` wraps; `h` goes back.
      await setup.mockInput.pressKey("l");
      await waitForFramePredicate(setup, (frame) => /▣ evidence:ev-[a-z0-9]{6} · before\.png/.test(frame) && frame.includes("1 / 2"), 6000);
      await setup.mockInput.pressKey("h");
      const back = await waitForFramePredicate(setup, (frame) => /▣ evidence:ev-[a-z0-9]{6} · after\.png/.test(frame), 6000);
      const evId = /▣ evidence:(ev-[a-z0-9]{6}) · after\.png/.exec(back)![1]!;

      await setup.mockInput.pressKey("c");
      await waitForFrameText(setup, `comment on evidence:${evId}`, 6000);
      await setup.mockInput.typeText("the fixed screen");
      setup.mockInput.pressEnter();
      const noted = await waitForFramePredicate(setup, (frame) => frame.includes("tester: the fixed screen") && frame.includes("after.png · 💬 1"), 8000);
      expect(noted).toContain("COMMENTS · 1");
      expect(JSON.stringify(JSON.parse(tk(repo, "comments", first)))).toContain(`"evidence:${evId}"`);

      // The Comments tab (tab, tab) lists it with its location.
      await setup.mockInput.pressTab();
      await setup.mockInput.pressTab();
      const comments = await waitForFrameText(setup, `→ evidence:${evId}`, 6000);
      expect(comments).toContain("tester: the fixed screen");
      expect(comments).not.toContain("h/l image");

      // [ / ] step tasks on Comments; the next task opens on Evidence again — the third has none.
      await setup.mockInput.pressKey("[");
      const warned = await waitForFramePredicate(setup, (frame) => header(frame, third) && frame.includes(NO_EVIDENCE_LINE), 6000);
      expect(warned).toContain("EVIDENCE · 0");
      expect(warned).not.toContain("▣ evidence:");
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 60000);

  test("the Diff tab is the full diff in place and its keys win: ] stays on the task, l toggles line numbers, 2 splits, v selects", async () => {
    const { repo, first, second, third } = bundleRepo();
    const { store, setup } = await renderBundle(repo, [first, second, third], first);
    try {
      await waitForFramePredicate(setup, (frame) => frame.includes("EVIDENCE · 2 │ DIFF · 1 file"), 12000);
      await setup.mockInput.pressTab();
      const diff = await waitForFramePredicate(setup, (frame) => frame.includes("EDIT_A") && frame.includes("]/[ hunk"), 8000);
      expect(diff).toContain(`tk/${first} ← `);
      expect(diff).toContain("file 1/1 · src/a.ts");
      expect(diff).not.toContain("▣ evidence:");
      expect(diff).toContain("A ✓ approve → next");
      const numbered = (frame: string): boolean => frame.split("\n").some((row) => /\b1 \+\s+export const a = 2/.test(row));
      expect(numbered(diff)).toBe(true);

      // `]` is the diff's next hunk here: the task does not change.
      await setup.mockInput.pressKey("]");
      await Bun.sleep(200);
      expect(header(setup.captureCharFrame(), first)).toBe(true);

      await setup.mockInput.pressKey("l");
      const plain = await waitForFramePredicate(setup, (frame) => frame.includes("EDIT_A") && !numbered(frame), 6000);
      expect(header(plain, first)).toBe(true);
      await setup.mockInput.pressKey("l");
      await waitForFramePredicate(setup, numbered, 6000);

      // `2` is the split layout, not the Board view; `1` is unified, not the List.
      await setup.mockInput.pressKey("2");
      await Bun.sleep(300);
      const split = setup.captureCharFrame();
      expect(header(split, first)).toBe(true);
      expect(split).toContain("EVIDENCE · 2 │ DIFF · 1 file");
      expect(split).toContain("]/[ hunk");
      await setup.mockInput.pressKey("1");
      await Bun.sleep(200);
      expect(header(setup.captureCharFrame(), first)).toBe(true);

      // `v` starts the diff's hunk selection instead of opening the full diff view; esc clears it in place.
      await setup.mockInput.pressKey("v");
      const selecting = await waitForFrameText(setup, "selecting hunks", 6000);
      expect(selecting).toContain("EVIDENCE · 2 │ DIFF");
      await setup.mockInput.pressEscape();
      const cleared = await waitForFramePredicate(setup, (frame) => !frame.includes("selecting hunks"), 6000);
      expect(cleared).toContain("]/[ hunk");

      // tab moves on to Comments; shift+tab is the rail's.
      await setup.mockInput.pressTab();
      const comments = await waitForFrameText(setup, "no comments yet", 6000);
      expect(comments).not.toContain("]/[ hunk");
      await setup.mockInput.pressTab({ shift: true });
      await waitForFrameText(setup, "host     ", 6000);
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 60000);

  test("the diff modal still opens over the Diff tab (V) and f expands to the full diff view", async () => {
    const { repo, first } = bundleRepo();
    const { store, setup } = await renderBundle(repo, null, first);
    try {
      await waitForFramePredicate(setup, (frame) => frame.includes("DIFF · 1 file"), 12000);
      await setup.mockInput.pressTab();
      await waitForFrameText(setup, "]/[ hunk", 8000);
      await setup.mockInput.pressKey("V");
      const modal = await waitForFrameText(setup, `${first} / src/a.ts`, 8000);
      expect(modal).toContain("f ⤢ full view · esc close");
      await setup.mockInput.pressKey("f");
      const full = await waitForFramePredicate(setup, (frame) => !frame.includes("f ⤢ full view") && frame.includes("q quit  c note"), 8000);
      expect(full).not.toContain("EVIDENCE");
      expect(full).toContain("EDIT_A");
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 40000);
});
