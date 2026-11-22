import { describe, expect, test } from "bun:test";
import { makeAnchor } from "@tasks/review/annotate";
import { parseBlocks } from "../src/annotate/blocks.js";
import { DocLayout, move, searchLayout, type Position } from "../src/annotate/layout.js";
import { selectionRange, startSelection } from "../src/annotate/selection.js";
import { snapshotDocument } from "../src/annotate/snapshot.js";
import { annotateLaunch } from "../src/annotate/launch.js";

const DOC = [
  "# Plan title",
  "",
  "Ship the **login page** by Friday, and make sure the `legacy` path is gone before the release.",
  "",
  "## Steps",
  "",
  "- first item with [a link](http://x.y) here",
  "- second item long enough to wrap around a narrow column",
  "  - nested one",
  "",
  "> quoted text",
  "> continues here",
  "",
  "```ts",
  "const a = 1;",
  "```",
  "",
  "| col a | col b |",
  "|---|---|",
  "| 1 | **two** |",
  "",
  "---",
].join("\n");

const motions = (layout: DocLayout, from: Position, keys: string): Position => {
  let at = from;
  for (const key of keys) at = move(layout, at, ({ w: "word", b: "back", e: "end", h: "left", l: "right", j: "down", k: "up", "0": "line-start", $: "line-end" } as const)[key as "w"]);
  return at;
};

describe("annotator blocks and layout", () => {
  test("top-level blocks keep exact source ranges", () => {
    const blocks = parseBlocks(DOC);
    expect(blocks.map((block) => block.kind)).toEqual(["heading", "paragraph", "heading", "list", "quote", "code", "table", "rule"]);
    expect(DOC.slice(blocks[3]!.start, blocks[3]!.end)).toBe("- first item with [a link](http://x.y) here\n- second item long enough to wrap around a narrow column\n  - nested one");
    expect(blocks[5]!.lang).toBe("ts");
    expect(blocks[2]!.line).toBe(5);
  });

  test("markers are hidden, decoration drawn, code beside a bar with its language", () => {
    const frame = snapshotDocument(DOC, { cols: 40 });
    expect(frame).toBe([
      "Plan title",
      "╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍",
      "",
      "Ship the login page by Friday, and make",
      "sure the legacy path is gone before the",
      "release.",
      "",
      "",
      "Steps",
      "",
      "• first item with a link here",
      "• second item long enough to wrap around",
      "  a narrow column",
      "  ◦ nested one",
      "",
      "▎ quoted text continues here",
      "",
      "▐ const a = 1;                        ts",
      "",
      "col a │ col b",
      "──────┼──────",
      "1     │ two",
      "",
      "────────────────────────────────────────",
    ].join("\n"));
  });

  test("a selection becomes the source range across a wrap, hidden markup included", () => {
    const layout = new DocLayout(DOC, 40, new Map());
    const start = layout.locate(DOC.indexOf("login"))!;
    expect(start).toEqual({ row: 3, col: 9 });
    // v + 8 × w + e: from "login" to the end of "sure", one row down (the wrap).
    const head = motions(layout, start, "wwwwwwwe");
    expect(head.row).toBe(4);
    const range = selectionRange(layout, { ...startSelection(start), head })!;
    expect(DOC.slice(range.start, range.end)).toBe("login page** by Friday, and make sure");
    // V: whole rows.
    const rows = selectionRange(layout, { ...startSelection(start, true), head: { row: 4, col: 0 } })!;
    expect(DOC.slice(rows.start, rows.end)).toBe("Ship the **login page** by Friday, and make sure the `legacy` path is gone before the");
  });

  test("the same source range maps to cells at any width (resize keeps notes on their text)", () => {
    const start = DOC.indexOf("login");
    const anchor = makeAnchor({ source: DOC, start, end: DOC.indexOf("gone") + 4, kind: "comment" });
    expect(snapshotDocument(DOC, { cols: 40, rows: 6, scroll: 3, notes: [anchor] })).toBe([
      "Ship the login page by Friday, and make",
      "         ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^",
      "sure the legacy path is gone before the",
      "^^^^^^^^^^^^^^^^^^^^^^^^^^^^",
      "release.",
      "",
      "",
      "Steps",
    ].join("\n"));
    expect(snapshotDocument(DOC, { cols: 24, rows: 5, scroll: 3, notes: [anchor] })).toBe([
      "Ship the login page by",
      "         ^^^^^^^^^^^^^",
      "Friday, and make sure",
      "^^^^^^^^^^^^^^^^^^^^^",
      "the legacy path is gone",
      "^^^^^^^^^^^^^^^^^^^^^^^",
      "before the release.",
      "",
    ].join("\n"));
  });

  test("motions: w b e 0 $ and vertical moves keep the column", () => {
    const layout = new DocLayout(DOC, 40, new Map());
    const at = layout.locate(DOC.indexOf("Ship"))!;
    expect(motions(layout, at, "w")).toEqual({ row: 3, col: 5 });
    expect(motions(layout, at, "we")).toEqual({ row: 3, col: 7 });
    expect(motions(layout, at, "wwb")).toEqual({ row: 3, col: 5 });
    expect(motions(layout, at, "$")).toEqual({ row: 3, col: 38 });
    expect(motions(layout, at, "$0")).toEqual({ row: 3, col: 0 });
    expect(motions(layout, { row: 3, col: 5 }, "j")).toEqual({ row: 4, col: 5 });
    // Down from the last paragraph row skips the gap rows to the next row with text.
    expect(motions(layout, { row: 5, col: 0 }, "j").row).toBe(8);
  });

  test("search runs over the text as shown, smart case, across wraps", () => {
    const layout = new DocLayout(DOC, 24, new Map());
    expect(searchLayout(layout, "login page").map((range) => DOC.slice(range.start, range.end))).toEqual(["login page"]);
    expect(searchLayout(layout, "make sure").map((range) => DOC.slice(range.start, range.end))).toEqual(["make sure"]);
    expect(searchLayout(layout, "item")).toHaveLength(2);
    expect(searchLayout(layout, "Item")).toHaveLength(0);
  });

  test("an outdated note is marked, not bound to other text", () => {
    const anchor = makeAnchor({ source: DOC, start: DOC.indexOf("legacy"), end: DOC.indexOf("legacy") + 6, kind: "delete" });
    const edited = DOC.replace("`legacy` path", "old path");
    expect(snapshotDocument(edited, { cols: 40, rows: 3, scroll: 3, notes: [anchor] })).toEndWith("[1 outdated]");
  });

  test("tk-tui annotate resolves a task id, a worktree file, and refuses a stray file without --task", async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, realpathSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = realpathSync(mkdtempSync(join((await import("node:os")).tmpdir(), "tk-annotate-launch-")));
    mkdirSync(join(root, ".worktrees/t1/docs"), { recursive: true });
    writeFileSync(join(root, ".worktrees/t1/docs/plan.md"), "# x\n");
    writeFileSync(join(root, "stray.md"), "# y\n");
    const issues = [{ id: "tk-a1", metadata: { worktree: join(root, ".worktrees/t1") } }, { id: "tk-b2", metadata: {} }];
    expect(annotateLaunch({ arg: "tk-b2", task: null, issues, root, cwd: root })).toEqual({ ok: true, link: "tk://annotate/tk-b2" });
    expect(annotateLaunch({ arg: ".worktrees/t1/docs/plan.md", task: null, issues, root, cwd: root })).toEqual({ ok: true, link: "tk://annotate/tk-a1?file=docs%2Fplan.md" });
    expect(annotateLaunch({ arg: "stray.md", task: null, issues, root, cwd: root }).ok).toBe(false);
    expect(annotateLaunch({ arg: "stray.md", task: "tk-b2", issues, root, cwd: root })).toEqual({ ok: true, link: "tk://annotate/tk-b2?file=stray.md" });
  });
});
