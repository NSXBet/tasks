import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendEvents, type EventDraft } from "../src/events/log";
import { mergedTail, type MergedCursor, type MergedSkip, type MergedTailHandle, type ProjectEvent } from "../src/events/merged";
import { recordWorkspace, workspaceKey } from "../src/registry";

const dirs: string[] = [];
const tails: MergedTailHandle[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "tk-merged-")); dirs.push(d); return d; };
afterEach(async () => {
  for (const t of tails.splice(0)) { t.stop(); await t.done; }
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const env = (): NodeJS.ProcessEnv => ({ ...process.env, TK_STATE_DIR: stateDir });
let stateDir = "";
const fresh = (): void => { stateDir = tmp(); };
const workspace = async (name: string): Promise<{ root: string; key: string }> => {
  const root = join(tmp(), name);
  mkdirSync(join(root, ".tasks"), { recursive: true });
  await recordWorkspace(root, env());
  return { root, key: workspaceKey(root) };
};
const emit = async (root: string, task: string, now: Date, type: EventDraft["type"] = "task.created"): Promise<void> => {
  await appendEvents(join(root, ".tasks"), [{ type, task, data: { title: task } }], { actor: "t", now });
};
const at = (s: number): Date => new Date(Date.UTC(2026, 0, 1, 0, 0, s));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const follow = async (options: Partial<Parameters<typeof mergedTail>[0]> = {}): Promise<{ tail: MergedTailHandle; seen: ProjectEvent[]; skips: MergedSkip[][] }> => {
  const seen: ProjectEvent[] = [];
  const skips: MergedSkip[][] = [];
  const tail = mergedTail({ env: env(), pollMs: 200, onEvents: (b) => { seen.push(...b); }, onSkipped: (s) => { skips.push([...s]); }, ...options });
  tails.push(tail);
  await tail.ready;
  return { tail, seen, skips };
};
const until = async (cond: () => boolean, ms = 5000): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(20);
  expect(cond()).toBe(true);
};

describe("mergedTail", () => {
  it("interleaves two workspaces by event time, tagged with project and path, keeping per-workspace seq", async () => {
    fresh();
    const a = await workspace("alpha"); const b = await workspace("beta");
    await emit(a.root, "a-old", at(0)); // before a live tail starts: not delivered
    const live = await follow();
    await emit(b.root, "b-live", at(1));
    await until(() => live.seen.length === 1);
    expect(live.seen[0]).toMatchObject({ project: b.key, path: b.root, seq: 1, type: "task.created", kind: "task.created", issueId: "b-live", at: at(1).toISOString() });
    // A replay delivers one batch, merged by event time (per-workspace order intact).
    await emit(a.root, "a1", at(2)); await emit(b.root, "b2", at(3)); await emit(a.root, "a2", at(4));
    const replay = await follow({ after: {} });
    await until(() => replay.seen.length === 5);
    expect(replay.seen.map((e) => [e.project, e.seq, e.issueId])).toEqual([
      [a.key, 1, "a-old"], [b.key, 1, "b-live"], [a.key, 2, "a1"], [b.key, 2, "b2"], [a.key, 3, "a2"],
    ]);
  });

  it("resumes from a cursor map; keys absent from the map replay from 0", async () => {
    fresh();
    const a = await workspace("alpha"); const b = await workspace("beta");
    await emit(a.root, "a1", at(1)); await emit(a.root, "a2", at(2)); await emit(b.root, "b1", at(3));
    const first = await follow({ after: { [a.key]: 1 } });
    await until(() => first.seen.length === 2);
    expect(first.seen.map((e) => [e.project, e.seq])).toEqual([[a.key, 2], [b.key, 1]]);
    expect(first.tail.cursor()).toEqual({ [a.key]: 2, [b.key]: 1 });
    const cursor: MergedCursor = first.tail.cursor();
    await emit(b.root, "b2", at(4));
    await until(() => first.seen.length === 3);
    first.tail.stop();
    const resumed = await follow({ after: cursor });
    await until(() => resumed.seen.length === 1);
    expect(resumed.seen.map((e) => [e.project, e.seq])).toEqual([[b.key, 2]]);
  });

  it("filters by workspace key, kinds and ids", async () => {
    fresh();
    const a = await workspace("alpha"); const b = await workspace("beta");
    const only = await follow({ workspaces: [b.key] });
    const typed = await follow({ kinds: ["task.deleted"], ids: ["x"] });
    await emit(a.root, "a1", at(1)); await emit(b.root, "b1", at(2));
    await emit(a.root, "x", at(3), "task.deleted"); await emit(a.root, "y", at(4), "task.deleted");
    await until(() => only.seen.length === 1 && typed.seen.length === 1);
    expect(only.seen.map((e) => e.project)).toEqual([b.key]);
    expect(typed.seen.map((e) => [e.project, e.issueId])).toEqual([[a.key, "x"]]);
  });

  it("picks up a workspace registered later (replayed from 0) and drops a removed one", async () => {
    fresh();
    const a = await workspace("alpha");
    const { seen, tail } = await follow();
    const late = await workspace("late");
    await emit(late.root, "l1", at(1));
    await until(() => seen.some((e) => e.project === late.key));
    expect(Object.keys(tail.cursor()).sort()).toEqual([a.key, late.key].sort());
    // Remove it from the registry: no longer followed.
    const { pruneWorkspaces } = await import("../src/registry");
    rmSync(join(late.root, ".tasks"), { recursive: true });
    await pruneWorkspaces(env());
    await until(() => !(late.key in tail.cursor()));
  });

  it("reports an unreadable workspace in skipped and keeps following the others", async () => {
    fresh();
    const a = await workspace("alpha"); const broken = await workspace("broken");
    rmSync(join(broken.root, ".tasks"), { recursive: true });
    const { seen, tail, skips } = await follow();
    expect(tail.skipped().map((s) => s.key)).toEqual([broken.key]);
    expect(skips.at(-1)?.[0]).toMatchObject({ key: broken.key, path: broken.root, error: { kind: "root_invalid" } });
    await emit(a.root, "a1", at(1));
    await until(() => seen.length === 1);
    expect(seen[0]!.project).toBe(a.key);
  });
});
