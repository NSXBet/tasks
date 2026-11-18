import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { waitForFramePredicate, waitForFrameText, waitForFrameWithout } from "./wait.js";
import { App } from "../src/app/App.js";
import { openTuiStore } from "../src/store.js";
import { bootSink, resolveTarget, type BootSlots } from "../src/app/routes.js";

const workspaces: string[] = [];
const workspace = (): string => {
  const value = mkdtempSync(join(tmpdir(), "tk-tui-boot-"));
  workspaces.push(value);
  return value;
};
afterEach(() => {
  while (workspaces.length) {
    const dir = workspaces.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* tmp cleanup best effort */ }
  }
});

/** Boot slots for one addressed issue; other slots at plain-launch defaults. */
const slotsFor = (overrides: Partial<BootSlots>): BootSlots => ({
  view: "list",
  detailId: null,
  helpOpen: false,
  modalId: null,
  diffOpen: false,
  reviewId: null,
  reviewFilter: null,
  graphId: null,
  composer: { mode: "closed", forId: null, initial: "", confirm: null, review: null },
  targetId: null,
  ...overrides,
});

describe("deep-link boot", () => {
  test("boots straight into the kanban board", async () => {
    const root = workspace();
    const store = await openTuiStore(root);
    const setup = await testRender(
      <App store={store} actor="tester" onQuit={() => {}} boot={slotsFor({ view: "board" })} />,
      { width: 100, height: 24, useThread: false },
    );
    try {
      const frame = await waitForFramePredicate(setup, (value) => value.includes("Open ("));
      expect(frame).toContain("Review (");
      expect(frame).toContain("Closed");
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  });

  test("boots into the task detail pane", async () => {
    const root = workspace();
    const store = await openTuiStore(root);
    const created = await store.surface.create({ title: "linked issue", priority: 1 });
    if (!created.ok) throw created.error;
    const setup = await testRender(
      <App store={store} actor="tester" onQuit={() => {}} boot={slotsFor({ view: "list", detailId: created.value.id, targetId: created.value.id })} />,
      { width: 100, height: 24, useThread: false },
    );
    try {
      const frame = await waitForFramePredicate(setup, (value) => value.includes("linked issue"));
      expect(frame).toContain(created.value.id);
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  });

  test("a deep link naming an absent issue boots and toasts", async () => {
    const root = workspace();
    const store = await openTuiStore(root);
    const setup = await testRender(
      <App store={store} actor="tester" onQuit={() => {}} boot={slotsFor({ view: "list", detailId: "tasks-zzz", targetId: "tasks-zzz" })} />,
      { width: 100, height: 24, useThread: false },
    );
    try {
      const frame = await waitForFramePredicate(setup, (value) => value.includes("unknown issue tasks-zzz"));
      expect(frame).toContain("tasks-zzz");
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  });
  test("tk://task?review=… boots the task view on the first task of the list", async () => {
    const root = workspace();
    const store = await openTuiStore(root);
    const titles = ["alpha review", "bravo review", "charlie review"];
    const ids: string[] = [];
    for (const title of titles) {
      const created = await store.surface.create({ title, priority: 1 });
      if (!created.ok) throw created.error;
      ids.push(created.value.id);
    }
    // The link `tk review <bravo> <alpha>` boots: second-created task first.
    const resolved = resolveTarget(`tk://task?review=${ids[1]},${ids[0]}`);
    if (!resolved.ok) throw new Error(resolved.error);
    const { sink, slots } = bootSink();
    resolved.target.apply(sink);
    expect(slots.reviewFilter).toEqual([ids[1]!, ids[0]!]);
    const setup = await testRender(
      <App store={store} actor="tester" onQuit={() => {}} boot={slots} />,
      { width: 140, height: 30, useThread: false },
    );
    try {
      const frame = await waitForFramePredicate(setup, (value) => value.includes("TASKS") && value.includes("bravo review"));
      // The TASKS cursor and the center column are both on the first id of the list.
      expect(frame).toContain("▎● bravo review");
      expect(frame).toContain(`${ids[1]!} · open`);
      expect(frame).not.toContain(`${ids[0]!} · open`);
      expect(frame).not.toContain("unknown issue");
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  });
});
