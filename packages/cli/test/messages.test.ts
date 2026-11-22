import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
const tmp = (): string => { const value = realpathSync(mkdtempSync(join(tmpdir(), "tk-msg-"))); dirs.push(value); return value; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
// An isolated registry and daemon socket (see deliveries.test.ts): -A spawns a daemon and must leave none behind.
const STATE = realpathSync(mkdtempSync(join(tmpdir(), "tk-st-")));
const RUNTIME = realpathSync(mkdtempSync(join(tmpdir(), "tkr-")));
const HERMETIC = { TK_SESSION: "", CLAUDE_CODE_SESSION_ID: "", TK_HARNESS: "", PI_SESSION_ID: "", CODEX_THREAD_ID: "", CURSOR_AGENT: "", CURSOR_CONVERSATION_ID: "", NO_COLOR: "1", TK_STATE_DIR: STATE, TK_RUNTIME_DIR: RUNTIME } as const;
const run = (directory: string, args: readonly string[], input?: string, env: Record<string, string> = {}) => {
  const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args], { stdin: input === undefined ? "ignore" : Buffer.from(input), stdout: "pipe", stderr: "pipe", env: { ...process.env, ...HERMETIC, ...env } });
  return { stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr), status: result.exitCode };
};
afterAll(() => { run(tmpdir(), ["daemon", "stop"]); rmSync(STATE, { recursive: true, force: true }); rmSync(RUNTIME, { recursive: true, force: true }); });
const json = <T>(directory: string, args: readonly string[], input?: string): T => { const r = run(directory, [...args, "--json"], input); expect(r.status, r.stderr).toBe(0); return JSON.parse(r.stdout) as T; };

interface Message { task: string; thread: string; session: string | null; state: string; unanswered: string[]; questions: { key: string; kind: string; prompt: string }[]; replies: { answers?: Record<string, unknown>; note?: string }[] }
interface Delivery { project: { key: string; path: string }; seq: number; task: string; kind: string; answer?: { thread: string; note: string | null; questions: { answer: unknown }[] } }

const ASK = `Two decisions before I wire the retry worker.

:::question
Which queue should failed webhook deliveries retry on?

Retries now share the jobs queue, so one slow endpoint delays every job.

Stopped: the retry worker cannot start until this is settled

- [ ] The existing jobs queue - no new infrastructure
- [ ] A dedicated retries queue - isolates slow retries

Recommended: A dedicated retries queue
:::

:::question-multi
Which alerts should fire?

- [ ] Slack
- [ ] Email
- [ ] Pager
:::
`;

const project = (): { root: string; id: string } => {
  const root = tmp();
  json(root, ["init", "--prefix", "mg"]);
  const { id } = json<{ id: string }>(root, ["create", "webhook retries"]);
  return { root, id };
};

describe("tk ask / say / messages / answer", () => {
  it("ask needs a session and a question block", () => {
    const { root, id } = project();
    const noSession = run(root, ["ask", id, ":::question\nOk?\n:::"]);
    expect(noSession.status).not.toBe(0);
    expect(noSession.stderr).toContain("--session");
    const noBlock = run(root, ["ask", id, "--session", "s1", "just words"]);
    expect(noBlock.status).not.toBe(0);
    expect(noBlock.stderr).toContain("tk say");
  });

  it("asks from stdin, lists open questions, answers by number and prefix, and delivers the answer to the asking session once", () => {
    const { root, id } = project();
    const sent = json<Message>(root, ["ask", id, "--session", "sess-ask"], ASK);
    expect(sent).toMatchObject({ task: id, session: "sess-ask", state: "open", unanswered: ["q1", "q2"] });
    expect(sent.questions.map((q) => q.kind)).toEqual(["single", "multi"]);

    const human = run(root, ["messages"]);
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toContain("1 open message in this project");
    expect(human.stdout).toContain("q1 Which queue should failed webhook deliveries retry on?");
    expect(human.stdout).toContain("2) A dedicated retries queue — isolates slow retries (recommended)");
    expect(human.stdout).toContain("stopped: the retry worker cannot start until this is settled");

    const bad = run(root, ["answer", id, sent.thread, "--pick", "q1=Kafka"]);
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain("not a choice of q1");

    const answered = json<Message>(root, ["answer", id, sent.thread, "--pick", "q1=2", "--pick", "q2=slack", "--pick", "q2=3", "--note", "go ahead"]);
    expect(answered.state).toBe("answered");
    expect(answered.replies[0]).toEqual(expect.objectContaining({ answers: { q1: ["A dedicated retries queue"], q2: ["Slack", "Pager"] }, note: "go ahead" }));
    expect(json<Message[]>(root, ["messages"])).toEqual([]);
    expect(run(root, ["show", id]).stdout).toContain("[answer] Q1 Which queue should failed webhook deliveries retry on?: A dedicated retries queue");

    const listed = json<{ items: Delivery[] }>(root, ["deliveries", "--session", "sess-ask"]).items.filter((item) => item.task === id);
    expect(listed.map((item) => item.kind)).toEqual(["answer"]);
    expect(listed[0]!.answer).toMatchObject({ thread: sent.thread, note: "go ahead" });
    expect(listed[0]!.answer!.questions.map((q) => q.answer)).toEqual([["A dedicated retries queue"], ["Slack", "Pager"]]);
    const ack = run(root, ["deliveries", "ack", "--session", "sess-ask", "--root", root, "--seq", String(listed[0]!.seq)]);
    expect(ack.status, ack.stderr).toBe(0);
    expect(json<{ items: Delivery[] }>(root, ["deliveries", "--session", "sess-ask"]).items.filter((item) => item.task === id)).toEqual([]);
    expect(json<{ items: Delivery[] }>(root, ["deliveries", "--session", "someone-else"]).items.filter((item) => item.task === id)).toEqual([]);
  });

  it("say sends a plain message (session from CLAUDE_CODE_SESSION_ID); a note-only reply answers it; messages <id> lists every state", () => {
    const { root, id } = project();
    const said = run(root, ["say", id, "The", "build", "is", "green", "--json"], undefined, { CLAUDE_CODE_SESSION_ID: "cc-123" });
    expect(said.status, said.stderr).toBe(0);
    const message = JSON.parse(said.stdout) as Message;
    expect(message).toMatchObject({ session: "cc-123", questions: [] });
    expect(json<Message[]>(root, ["messages"])).toEqual([]);
    expect(json<Message[]>(root, ["messages", "--all"]).map((row) => row.thread)).toEqual([message.thread]);
    json(root, ["answer", id, message.thread, "--note", "great, merge it"]);
    const listing = json<{ messages: Message[]; counts: Record<string, number> }>(root, ["messages", id]);
    expect(listing.counts).toMatchObject({ total: 1, answered: 1, open: 0 });
    expect(run(root, ["messages", id]).stdout).toContain("note (");
  });

  it("messages -A lists open questions across projects as <key>:<id>", () => {
    const a = project();
    const b = project();
    json(a.root, ["ask", a.id, "--session", "s-a", ":::question\nDeploy today?\n- [ ] yes\n- [ ] no\n:::"]);
    json(b.root, ["ask", b.id, "--session", "s-b", ":::question-text\nName for the queue?\n:::"]);
    const all = json<{ items: (Message & { qualifiedId: string; project: { path: string } })[]; skipped: unknown[] }>(a.root, ["messages", "-A"]);
    const mine = all.items.filter((item) => item.project.path === a.root || item.project.path === b.root);
    expect(mine).toHaveLength(2);
    for (const item of mine) expect(item.qualifiedId).toMatch(/^[^:]+:mg-/);
    const human = run(a.root, ["messages", "-A"]);
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toContain("across projects");
    expect(human.stdout).toContain("Deploy today?");
    expect(human.stdout).toContain("Name for the queue?");
  });
});
