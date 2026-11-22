import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordWorkspace, workspaceKey } from "@tasks/surface";
import { connectDaemon, connectOrSpawn, startDaemon, type DaemonHandle, type RpcClient } from "../src/index";
import { cleanStaleSocket, daemonSocketPath } from "../src/socket";

type Item = { seq: number; task: string; kind: string; comment?: { file: string | null; line: number | null; body: string } };
type Fan = { workspaces: { key: string; path: string; value: { session: string; cursor: number; items: Item[] } }[]; skipped: unknown[] };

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
  const root = tmp("tk-deliveries-");
  const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "../../cli/src/tk.ts"), "-C", root, "init", "--json"], { stdout: "pipe", stderr: "pipe", env: process.env });
  expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
  await recordWorkspace(root);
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

/** A task finished by `session`, with one open review thread on a.ts:2. */
const finishedTask = async (client: RpcClient, session: string, title: string): Promise<string> => {
  const metadata = { reviewThreads: { version: 1, threads: [{ id: "t1", filePath: "a.ts", line: 2, rootCommentId: "tkr-t1", replyCommentIds: [], resolved: false, body: "rename this" }] } };
  const issue = (await client.call("issue.create", { title, branch: "task/x", metadata: { ...metadata, changeset: { base: "main" } } })) as { id: string };
  await client.call("issue.finish", { id: issue.id, session });
  return issue.id;
};

const pending = async (session: string): Promise<Fan> => (await (await rootless()).call("agent.deliveries", { session })) as Fan;
const itemsOf = (fan: Fan): (Item & { key: string; path: string })[] => fan.workspaces.flatMap((w) => w.value.items.map((item) => ({ ...item, key: w.key, path: w.path })));

beforeEach(async () => {
  previousState = process.env["TK_STATE_DIR"];
  process.env["TK_STATE_DIR"] = tmp("tk-deliveries-state-");
  process.env["TKD_SOCKET"] = join(tmpdir(), `tkd-deliv-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`);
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

describe("agent.deliveries / agent.ack", () => {
  it("lists sent comments and the verdict for the finishing session once, across projects; ack stops redelivery; other sessions see nothing", async () => {
    const a = await workspace();
    const b = await workspace();
    const ca = await rooted(a);
    const cb = await rooted(b);
    const mine = "sess-mine";
    const other = "sess-other";

    const t1 = await finishedTask(ca, mine, "alpha");
    const t2 = await finishedTask(cb, mine, "beta");
    const t3 = await finishedTask(ca, other, "gamma");
    expect(itemsOf(await pending(mine))).toEqual([]);

    await ca.call("comments.send", { id: t1 });
    await ca.call("issue.status", { id: t1, status: "rejected" });
    await cb.call("issue.status", { id: t2, status: "approved" });
    await ca.call("issue.status", { id: t3, status: "approved" });

    const first = itemsOf(await pending(mine));
    const tagged = (items: (Item & { key: string })[]) => items.map((i) => `${i.key} ${i.task} ${i.kind}`).sort();
    expect(tagged(first)).toEqual([`${workspaceKey(a)} ${t1} comment`, `${workspaceKey(a)} ${t1} rejected`, `${workspaceKey(b)} ${t2} approved`].sort());
    // Within a project, oldest first: the comment went before the verdict.
    expect(first.filter((i) => i.path === a).map((i) => i.kind)).toEqual(["comment", "rejected"]);
    const comment = first.find((i) => i.kind === "comment")!;
    expect(comment.comment).toMatchObject({ file: "a.ts", line: 2 });

    // Listing is a read: the same items come back until acked.
    expect(itemsOf(await pending(mine))).toHaveLength(3);

    // The other session sees only its own task's verdict.
    expect(itemsOf(await pending(other)).map((i) => [i.task, i.kind])).toEqual([[t3, "approved"]]);

    // Ack per project: a's batch, then b's.
    const lastA = Math.max(...first.filter((i) => i.path === a).map((i) => i.seq));
    expect(await ca.call("agent.ack", { session: mine, seq: lastA })).toEqual({ session: mine, cursor: lastA });
    expect(itemsOf(await pending(mine)).map((i) => i.task)).toEqual([t2]);
    const lastB = first.find((i) => i.path === b)!.seq;
    await cb.call("agent.ack", { session: mine, seq: lastB });
    expect(itemsOf(await pending(mine))).toEqual([]);
    // The cursor never moves back.
    expect(await ca.call("agent.ack", { session: mine, seq: 0 })).toEqual({ session: mine, cursor: lastA });
    expect(itemsOf(await pending(mine))).toEqual([]);

    // A later round (re-finish, then reject again) is delivered once more.
    await ca.call("issue.finish", { id: t1, session: mine });
    await ca.call("issue.status", { id: t1, status: "rejected" });
    expect(itemsOf(await pending(mine)).map((i) => [i.task, i.kind])).toEqual([[t1, "rejected"]]);
  });

  it("a task re-finished by another session stops delivering to the first", async () => {
    const a = await workspace();
    const ca = await rooted(a);
    const t1 = await finishedTask(ca, "s1", "alpha");
    await ca.call("issue.status", { id: t1, status: "rejected" });
    await ca.call("issue.finish", { id: t1, session: "s2" });
    await ca.call("issue.status", { id: t1, status: "approved" });
    expect(itemsOf(await pending("s1")).map((i) => i.kind)).toEqual(["rejected"]);
    expect(itemsOf(await pending("s2")).map((i) => i.kind)).toEqual(["approved"]);
  });
});
