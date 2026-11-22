import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordWorkspace, workspaceKey } from "@tasks/surface";
import { connectDaemon, connectOrSpawn, startDaemon, type DaemonHandle, type RpcClient } from "../src/index";
import { cleanStaleSocket, daemonSocketPath } from "../src/socket";

type Item = { seq: number; task: string; kind: string; actor: string; answer?: { thread: string; note: string | null; questions: { key: string; prompt: string; answer: unknown }[] } };
type Fan<T> = { workspaces: { key: string; path: string; value: T }[]; skipped: unknown[] };
type Message = { task: string; thread: string; session: string | null; state: string; unanswered: string[]; questions: { key: string }[] };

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
  const root = tmp("tk-messages-");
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


const ASK = ":::question\nWhich queue?\n\n- [ ] jobs - shared\n- [ ] retries - isolated\n\nRecommended: retries\n:::\n\n:::question-text\nAnything else?\n:::";

describe("message.* verbs", () => {
  it("send, list, answer on one task; message.inbox fans out across projects; the answer reaches the asking session once through agent.deliveries", async () => {
    const a = await workspace();
    const b = await workspace();
    const ca = await rooted(a);
    const cb = await rooted(b);
    const ta = (await ca.call("issue.create", { title: "alpha" })) as { id: string };
    const tb = (await cb.call("issue.create", { title: "beta" })) as { id: string };

    const sent = (await ca.call("message.send", { id: ta.id, body: ASK, session: "sess-ask" })) as Message;
    expect(sent).toMatchObject({ task: ta.id, session: "sess-ask", state: "open", unanswered: ["q1", "q2"] });
    await cb.call("message.send", { id: tb.id, body: ":::question\nOk?\n:::", session: "sess-b" });
    await cb.call("message.send", { id: tb.id, body: "plain FYI", session: "sess-b" });

    const listed = (await ca.call("message.list", { id: ta.id })) as { messages: Message[]; counts: Record<string, number> };
    expect(listed.counts).toEqual({ total: 1, open: 1, answered: 0, openQuestions: 2 });

    const inbox = (await (await rootless()).call("message.inbox", {})) as Fan<(Message & { id: string; title: string })[]>;
    const rows = inbox.workspaces.flatMap((ws) => ws.value.map((row) => [ws.path, row.id, row.title]));
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual([a, ta.id, "alpha"]);
    expect(rows).toContainEqual([b, tb.id, "beta"]);
    const all = (await (await rootless()).call("message.inbox", { all: true })) as Fan<Message[]>;
    expect(all.workspaces.flatMap((ws) => ws.value)).toHaveLength(3);

    const deliveriesBefore = (await (await rootless()).call("agent.deliveries", { session: "sess-ask" })) as Fan<{ items: Item[] }>;
    expect(deliveriesBefore.workspaces.flatMap((ws) => ws.value.items)).toEqual([]);

    const answered = (await ca.call("message.answer", { id: ta.id, thread: sent.thread, answers: { q1: ["2"], q2: "ship it" }, note: "thanks" })) as Message;
    expect(answered.state).toBe("answered");
    await expect(ca.call("message.answer", { id: ta.id, thread: sent.thread, answers: { q1: ["nope"] } })).rejects.toThrow(/not a choice/);

    const fan = (await (await rootless()).call("agent.deliveries", { session: "sess-ask" })) as Fan<{ items: Item[] }>;
    const items = fan.workspaces.flatMap((ws) => ws.value.items.map((item) => ({ ...item, path: ws.path })));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "answer", task: ta.id, path: a, answer: { thread: sent.thread, note: "thanks" } });
    expect(items[0]!.answer!.questions.map((q) => q.answer)).toEqual([["retries"], "ship it"]);
    expect(((await (await rootless()).call("agent.deliveries", { session: "sess-b" })) as Fan<{ items: Item[] }>).workspaces.flatMap((ws) => ws.value.items)).toEqual([]);

    await ca.call("agent.ack", { session: "sess-ask", seq: items[0]!.seq });
    const after = (await (await rootless()).call("agent.deliveries", { session: "sess-ask" })) as Fan<{ items: Item[] }>;
    expect(after.workspaces.flatMap((ws) => ws.value.items)).toEqual([]);

    const inboxAfter = (await (await rootless()).call("message.inbox", {})) as Fan<Message[]>;
    expect(inboxAfter.workspaces.flatMap((ws) => ws.value.map((row) => row.task))).toEqual([tb.id]);
  });
});
