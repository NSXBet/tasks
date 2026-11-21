import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordWorkspace, workspaceKey } from "@tasks/surface";
import { connectDaemon, connectOrSpawn, startDaemon, type DaemonHandle, type RpcClient } from "../src/index";
import { cleanStaleSocket, daemonSocketPath } from "../src/socket";

type Fan<T = unknown> = { workspaces: { key: string; path: string; value: T }[]; skipped: { key: string; path: string; error: { kind: string; message: string } }[] };

const dirs: string[] = [];
const clients: RpcClient[] = [];
let handle: DaemonHandle | undefined;
let previousState: string | undefined;

const tmp = (prefix: string): string => {
  const value = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(value);
  return value;
};
const workspace = async (): Promise<string> => {
  const root = tmp("tk-fanout-");
  const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "../../cli/src/tk.ts"), "-C", root, "init", "--json"], { stdout: "pipe", stderr: "pipe", env: process.env });
  expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
  await recordWorkspace(root); // what any tk command run inside the workspace does, into this test's own state dir
  return root;
};
const rooted = async (root: string): Promise<RpcClient> => {
  const client = await connectOrSpawn(root, { spawnTimeoutMs: 2000 });
  clients.push(client);
  return client;
};
const rootless = async (): Promise<RpcClient> => {
  const client = await connectDaemon();
  if (client === null) throw new Error("no daemon");
  clients.push(client);
  return client;
};

beforeEach(async () => {
  // Never touch the real registry: a fresh state dir per test, inherited by the spawned `tk init`.
  previousState = process.env["TK_STATE_DIR"];
  process.env["TK_STATE_DIR"] = tmp("tk-fanout-state-");
  process.env["TKD_SOCKET"] = join(tmpdir(), `tkd-fanout-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`);
  handle = await startDaemon({ idleMs: 0 });
});
afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await handle?.stop();
  await cleanStaleSocket(daemonSocketPath()).catch(() => {});
  delete process.env["TKD_SOCKET"];
  if (previousState === undefined) delete process.env["TK_STATE_DIR"];
  else process.env["TK_STATE_DIR"] = previousState;
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("daemon fan-out", () => {
  it("rootless list verbs return every registered workspace's result tagged with key and path; rooted calls are unchanged", async () => {
    const a = await workspace();
    const b = await workspace();
    const ca = await rooted(a);
    const cb = await rooted(b);
    await ca.call("issue.create", { title: "alpha one" });
    await ca.call("issue.create", { title: "alpha two" });
    await cb.call("issue.create", { title: "beta one" });

    const any = await rootless();
    const listed = (await any.call("issue.list")) as Fan<{ title: string }[]>;
    expect(listed.skipped).toEqual([]);
    const byKey = new Map(listed.workspaces.map((w) => [w.key, w]));
    expect([...byKey.keys()].sort()).toEqual([workspaceKey(a), workspaceKey(b)].sort());
    expect(byKey.get(workspaceKey(a))!.path).toBe(a);
    expect(byKey.get(workspaceKey(a))!.value.map((i) => i.title).sort()).toEqual(["alpha one", "alpha two"]);
    expect(byKey.get(workspaceKey(b))!.value.map((i) => i.title)).toEqual(["beta one"]);

    // Rooted: exactly today's shape (a bare array), no tagging.
    const plain = (await ca.call("issue.list")) as { title: string }[];
    expect(Array.isArray(plain)).toBe(true);
    expect(plain).toHaveLength(2);

    // Other verbs share the mechanism: object-valued (board.get, views.counts) and filtered params (issue.search).
    const board = (await any.call("board.get")) as Fan<{ issues: unknown[]; actor: string }>;
    expect(board.workspaces.map((w) => w.value.issues.length).sort()).toEqual([1, 2]);
    const counts = (await any.call("views.counts")) as Fan<{ total: number }>;
    expect(counts.workspaces.map((w) => w.value.total).sort()).toEqual([1, 2]);
    const found = (await any.call("issue.search", { text: "beta" })) as Fan<{ title: string }[]>;
    expect(found.workspaces.flatMap((w) => w.value.map((i) => i.title))).toEqual(["beta one"]);
    const ready = (await any.call("issue.ready", { limit: 1 })) as Fan<unknown[]>;
    expect(ready.workspaces.every((w) => w.value.length <= 1)).toBe(true);
  });

  it("the workspaces param restricts the fan-out to the named keys", async () => {
    const a = await workspace();
    const b = await workspace();
    await (await rooted(a)).call("issue.create", { title: "in a" });
    await (await rooted(b)).call("issue.create", { title: "in b" });
    const any = await rootless();
    const only = (await any.call("views.all", { workspaces: [workspaceKey(b)] })) as Fan<{ title: string }[]>;
    expect(only.workspaces.map((w) => w.key)).toEqual([workspaceKey(b)]);
    expect(only.workspaces[0]!.value.map((i) => i.title)).toEqual(["in b"]);
    const none = (await any.call("views.all", { workspaces: ["nope-000000"] })) as Fan;
    expect(none).toEqual({ workspaces: [], skipped: [] });
  });

  it("skips an unreadable or missing workspace and reports it, without failing the call", async () => {
    const good = await workspace();
    await (await rooted(good)).call("issue.create", { title: "still here" });
    const bare = tmp("tk-fanout-bare-"); // registered but has no .tasks/
    const gone = join(tmp("tk-fanout-gone-"), "deleted");
    mkdirSync(join(gone, ".tasks"), { recursive: true });
    await recordWorkspace(bare);
    await recordWorkspace(gone);
    rmSync(gone, { recursive: true, force: true });

    const any = await rootless();
    const result = (await any.call("issue.list")) as Fan<{ title: string }[]>;
    expect(result.workspaces.map((w) => w.key)).toEqual([workspaceKey(good)]);
    expect(result.workspaces[0]!.value.map((i) => i.title)).toEqual(["still here"]);
    expect(result.skipped.map((s) => s.key).sort()).toEqual([workspaceKey(bare), workspaceKey(gone)].sort());
    expect(result.skipped.every((s) => s.error.kind === "root_invalid" && s.error.message.length > 0)).toBe(true);
  });

  it("opens surfaces lazily and reuses them: only workspaces actually read hold a surface", async () => {
    const a = await workspace();
    const b = await workspace();
    const any = await rootless();
    expect(handle!.status().roots).toEqual([]);
    await any.call("views.counts", { workspaces: [workspaceKey(a)] });
    expect(handle!.status().roots).toEqual([a]);
    await any.call("views.counts");
    expect([...handle!.status().roots].sort()).toEqual([a, b].sort());
  });

  it("write verbs and id-addressed verbs without root keep failing root_invalid", async () => {
    await workspace();
    const any = await rootless();
    await expect(any.call("issue.create", { title: "x" })).rejects.toThrow(/root_invalid/);
    await expect(any.call("issue.show", { id: "tk-1" })).rejects.toThrow(/root_invalid/);
  });

  it("workspaces.list returns the registry without a root", async () => {
    const a = await workspace();
    const b = await workspace();
    const any = await rootless();
    const result = (await any.call("workspaces.list")) as { workspaces: { key: string; path: string; lastSeen: string }[] };
    expect(result.workspaces.map((w) => w.key).sort()).toEqual([workspaceKey(a), workspaceKey(b)].sort());
    expect(result.workspaces.every((w) => typeof w.lastSeen === "string")).toBe(true);
    // A rooted call to the same verb works too (it ignores the root).
    const viaRoot = (await (await rooted(a)).call("workspaces.list")) as { workspaces: unknown[] };
    expect(viaRoot.workspaces).toHaveLength(2);
  });
});

type Seen = { tag: string; project?: string; path?: string; seq: number; kind: string; title?: string };
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 6000): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await delay(25);
  expect(cond()).toBe(true);
};
const listener = async (root: string, seen: Seen[]): Promise<RpcClient> => {
  const client = await connectOrSpawn(root, {
    spawnTimeoutMs: 2000,
    onEvent: (tag, event) => {
      const e = event as unknown as { project?: string; path?: string; seq: number; kind: string; data?: { title?: string } };
      seen.push({ tag, ...(e.project === undefined ? {} : { project: e.project }), ...(e.path === undefined ? {} : { path: e.path }), seq: e.seq, kind: e.kind, ...(e.data?.title === undefined ? {} : { title: e.data.title }) });
    },
  });
  clients.push(client);
  return client;
};

describe("daemon merged events", () => {
  it("events.subscribe without root streams every workspace tagged with project/path; a workspaces filter narrows it; a rooted subscription is unchanged", async () => {
    const a = await workspace();
    const b = await workspace();
    const ca = await rooted(a);
    const cb = await rooted(b);
    const all: Seen[] = [];
    const filtered: Seen[] = [];
    const rootedSeen: Seen[] = [];
    const sub = await listener(a, all);
    const sub2 = await listener(a, filtered);
    const sub3 = await listener(a, rootedSeen);
    await sub.call("events.subscribe", { subscription: "all", interval: 250 });
    await sub2.call("events.subscribe", { subscription: "only-b", workspaces: [workspaceKey(b)], interval: 250 });
    await sub3.call("events.subscribe", { subscription: "rooted", root: a, interval: 250 });

    await ca.call("issue.create", { title: "alpha one" });
    await cb.call("issue.create", { title: "beta one" });
    await until(() => all.some((e) => e.title === "alpha one") && all.some((e) => e.title === "beta one"));
    const alpha = all.find((e) => e.title === "alpha one")!;
    const beta = all.find((e) => e.title === "beta one")!;
    expect(alpha).toMatchObject({ tag: "all", project: workspaceKey(a), kind: "task.created" });
    expect(beta).toMatchObject({ project: workspaceKey(b), kind: "task.created" });
    expect(alpha.path).toBe(a.replace(/^\/private/, ""));

    await until(() => filtered.some((e) => e.title === "beta one"));
    await delay(300);
    expect(filtered.every((e) => e.project === workspaceKey(b))).toBe(true);
    // Rooted: the bare single-workspace event (no project tag), only that workspace.
    await until(() => rootedSeen.some((e) => e.title === "alpha one"));
    expect(rootedSeen.every((e) => e.project === undefined && e.title !== "beta one")).toBe(true);
  });

  it("resumes from a cursor map and picks up a workspace registered after subscribing", async () => {
    const a = await workspace();
    const ca = await rooted(a);
    await ca.call("issue.create", { title: "before" });
    const seen: Seen[] = [];
    const sub = await listener(a, seen);
    // Cursor {} replays everything; a cursor at the log's end replays nothing.
    await sub.call("events.subscribe", { subscription: "replay", after: {}, interval: 250 });
    await until(() => seen.some((e) => e.title === "before"));
    seen.length = 0;
    await sub.call("events.subscribe", { subscription: "resume", after: { [workspaceKey(a)]: 1 }, interval: 250 });
    await ca.call("issue.create", { title: "second" });
    await until(() => seen.some((e) => e.tag === "resume" && e.title === "second"));
    expect(seen.filter((e) => e.tag === "resume").every((e) => e.seq > 1)).toBe(true);

    const late = await workspace(); // registered after the subscription began
    const cl = await rooted(late);
    await cl.call("issue.create", { title: "late one" });
    await until(() => seen.some((e) => e.tag === "resume" && e.title === "late one" && e.project === workspaceKey(late)));
  });

  it("validates rootless params: after must be a cursor map, label is refused, workspaces needs keys", async () => {
    const a = await workspace();
    const sub = await listener(a, []);
    await expect(sub.call("events.subscribe", { subscription: "x", after: 3 })).rejects.toThrow(/cursor map/);
    await expect(sub.call("events.subscribe", { subscription: "x", label: "l" })).rejects.toThrow(/label/);
    await expect(sub.call("events.subscribe", { subscription: "x", workspaces: [1] })).rejects.toThrow(/workspaces/);
    await expect(sub.call("events.subscribe", { subscription: "x", root: a, after: {} })).rejects.toThrow(/non-negative integer/);
  });
});
