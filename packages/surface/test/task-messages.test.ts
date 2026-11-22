import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { commentSummary } from "@tasks/domain";
import { createSurface, getOrThrow, readEvents, selectDeliveries, type TasksSurface } from "../src/index.js";
import { normalizeAnswers, parseQuestionBlocks, recommendedLabels, resolveChoice, taskMessages } from "../src/operations/task-messages.js";
import { reviewComments } from "../src/operations/review-comments.js";

const ASK = `I need two decisions.

:::question
Where should we keep the edit that loses a sync conflict?

When two devices edit one note offline, the later save wins.

Stopped: the sync worker cannot start

Holds up: sync-worker; conflict-ui

- [ ] Nowhere — silent loss, as today
- [ ] Local only, purged after 30 days — cheap
- [ ] Server-side per user - needs retention

Recommended: Local only, purged after 30 days
:::

:::question-multi
Which platforms first?

- [ ] iOS
- [ ] Android
- [x] Web

Recommended: iOS and Web
:::

:::question-text
Anything else?
:::
`;

describe(":::question parser", () => {
  it("reads prompt, context, choices (label — why), Recommended, Stopped, Holds up, kinds and keys", () => {
    const [q1, q2, q3] = parseQuestionBlocks(ASK);
    expect(q1).toEqual({
      key: "q1", kind: "single", prompt: "Where should we keep the edit that loses a sync conflict?",
      context: "When two devices edit one note offline, the later save wins.",
      choices: [
        { label: "Nowhere", description: "silent loss, as today" },
        { label: "Local only, purged after 30 days", description: "cheap" },
        { label: "Server-side per user", description: "needs retention" },
      ],
      recommended: "Local only, purged after 30 days", stopped: "the sync worker cannot start", holdsUp: "sync-worker; conflict-ui",
    });
    expect(q2).toMatchObject({ key: "q2", kind: "multi", choices: [{ label: "iOS" }, { label: "Android" }, { label: "Web", settled: true }] });
    expect(recommendedLabels(q2!)).toEqual(["iOS", "Web"]);
    expect(recommendedLabels(q1!)).toEqual(["Local only, purged after 30 days"]);
    expect(q3).toEqual({ key: "q3", kind: "text", prompt: "Anything else?" });
  });

  it("a block without choices is free text; negative Stopped/Holds up drop; fenced blocks and prose are ignored", () => {
    const body = "intro\n\n```md\n:::question\nNot a question\n:::\n```\n\n:::question\nPick a name?\n\nStopped: no\n\nHolds up: none\n:::\n\n:::question\n:::";
    expect(parseQuestionBlocks(body)).toEqual([{ key: "q1", kind: "text", prompt: "Pick a name?" }]);
    expect(parseQuestionBlocks("no blocks here")).toEqual([]);
    expect(parseQuestionBlocks(":::question\nUnclosed?\n- [ ] a\n- [ ] b")).toMatchObject([{ kind: "single", choices: [{ label: "a" }, { label: "b" }] }]);
  });

  it("choices resolve by label, case, number or unique prefix; answers are checked against the questions", () => {
    const [q1, q2] = parseQuestionBlocks(ASK);
    expect(resolveChoice(q1!, "Nowhere")).toBe("Nowhere");
    expect(resolveChoice(q1!, "local only, purged after 30 days")).toBe("Local only, purged after 30 days");
    expect(resolveChoice(q1!, "3")).toBe("Server-side per user");
    expect(resolveChoice(q1!, "serv")).toBe("Server-side per user");
    expect(resolveChoice(q1!, "zzz")).toBeNull();
    const message = { thread: "m1", questions: parseQuestionBlocks(ASK) };
    expect(normalizeAnswers(message, { q1: ["2"], q2: ["ios", "web", "iOS"], q3: " later " })).toEqual({ q1: ["Local only, purged after 30 days"], q2: ["iOS", "Web"], q3: "later" });
    expect(normalizeAnswers(message, { q1: "keep both" })).toEqual({ q1: "keep both" });
    expect(() => normalizeAnswers(message, { q9: ["1"] })).toThrow(/no question q9/);
    expect(() => normalizeAnswers(message, { q1: ["1", "2"] })).toThrow(/takes one pick/);
    expect(() => normalizeAnswers(message, { q1: ["nope"] })).toThrow(/not a choice of q1/);
    expect(() => normalizeAnswers(message, { q3: ["x"] })).toThrow(/free-text question/);
    expect(q2!.kind).toBe("multi");
  });
});

const dirs: string[] = [];
const surfaces: TasksSurface[] = [];
afterEach(async () => {
  for (const surface of surfaces.splice(0)) await surface.store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const fresh = async (): Promise<TasksSurface> => {
  const root = mkdtempSync(join(tmpdir(), "tk-messages-"));
  dirs.push(root);
  const surface = await createSurface({ root, actor: "yuri" });
  surfaces.push(surface);
  return surface;
};
const value = <T>(outcome: { ok: true; value: T } | { ok: false; error: { message: string } }): T => {
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.value;
};

describe("task messages (store)", () => {
  it("send → list → answer round-trips; the reply is recorded and the asking session gets one answer delivery", async () => {
    const surface = await fresh();
    const task = value(await surface.create({ title: "storage" }));
    const sent = value(await surface.messageSend(task.id, { body: ASK, session: "sess-ask" }));
    expect(sent).toMatchObject({ task: task.id, from: "agent", session: "sess-ask", state: "open", unanswered: ["q1", "q2", "q3"] });
    expect(sent.questions).toHaveLength(3);

    const listed = value(await surface.messageList(task.id));
    expect(listed.counts).toEqual({ total: 1, open: 1, answered: 0, openQuestions: 3 });
    expect(value(await surface.messageInbox()).map((row) => [row.id, row.thread])).toEqual([[task.id, sent.thread]]);

    const answered = value(await surface.messageAnswer(task.id, sent.thread, { answers: { q1: ["2"], q2: ["iOS", "Web"] }, note: "nice" }));
    expect(answered.state).toBe("answered");
    expect(answered.unanswered).toEqual(["q3"]);
    expect(answered.replies).toEqual([expect.objectContaining({ author: "yuri", answers: { q1: ["Local only, purged after 30 days"], q2: ["iOS", "Web"] }, note: "nice" })]);
    expect(value(await surface.messageInbox())).toEqual([]);

    const events = await readEvents(surface.store.tasksDir);
    const kinds = events.filter((event) => event.type === "task.comment").map((event) => event.data["kind"]);
    expect(kinds).toEqual(["message", "answer"]);
    const deliveries = selectDeliveries(events, "sess-ask", 0);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ kind: "answer", task: task.id, actor: "yuri", answer: { thread: sent.thread, note: "nice" } });
    expect(deliveries[0]!.answer!.questions.map((question) => question.answer)).toEqual([["Local only, purged after 30 days"], ["iOS", "Web"], null]);
    expect(selectDeliveries(events, "someone-else", 0)).toEqual([]);
    expect(selectDeliveries(events, "sess-ask", deliveries[0]!.seq)).toEqual([]);
  });

  it("answers go to the asking session even when another session finished the task", async () => {
    const surface = await fresh();
    const task = value(await surface.create({ title: "owned elsewhere", branch: "tk/x", metadata: { changeset: { base: "main" } } }));
    const sent = value(await surface.messageSend(task.id, { body: "Status?", session: "asker" }));
    value(await surface.finish(task.id, "finisher"));
    value(await surface.messageAnswer(task.id, sent.thread, { note: "going well" }));
    const events = await readEvents(surface.store.tasksDir);
    expect(selectDeliveries(events, "asker", 0).map((d) => d.kind)).toEqual(["answer"]);
    expect(selectDeliveries(events, "finisher", 0)).toEqual([]);
  });

  it("refuses empty answers, unknown threads and review threads; plain messages stay out of the default inbox", async () => {
    const surface = await fresh();
    const task = value(await surface.create({ title: "x" }));
    const plain = value(await surface.messageSend(task.id, { body: "FYI: the build is green", session: "s" }));
    expect(plain.questions).toEqual([]);
    expect(value(await surface.messageInbox())).toEqual([]);
    expect(value(await surface.messageInbox({ all: true }))).toHaveLength(1);
    const empty = await surface.messageAnswer(task.id, plain.thread, {});
    expect(empty.ok).toBe(false);
    const missing = await surface.messageAnswer(task.id, "m-nope", { note: "x" });
    expect(missing.ok ? null : missing.error.kind).toBe("not_found");
    expect((await surface.messageSend(task.id, { body: "  " })).ok).toBe(false);
  });

  it("stores attachments as evidence and lists the paths", async () => {
    const surface = await fresh();
    const task = value(await surface.create({ title: "with files" }));
    const file = join(surface.store.root, "plan.md");
    writeFileSync(file, "# plan\n");
    const sent = value(await surface.messageSend(task.id, { body: "Read the plan", session: "s", attachments: [file] }));
    expect(sent.attachments).toEqual([{ path: file, evidence: expect.stringMatching(/.+/) }]);
  });

  it("back-compat: message threads leave review comments, counts and old threads untouched", async () => {
    const surface = await fresh();
    const legacy = { reviewThreads: { version: 1, threads: [{ id: "t1", filePath: "a.ts", line: 2, rootCommentId: "tkr-t1", replyCommentIds: [], resolved: false }] } };
    const task = value(await surface.create({ title: "mixed", metadata: legacy }));
    const sent = value(await surface.messageSend(task.id, { body: ":::question\nOk?\n- [ ] yes\n- [ ] no\n:::", session: "s" }));
    const issue = value(await surface.store.transact((uow) => getOrThrow(uow, task.id)));
    const threads = (issue.metadata["reviewThreads"] as { threads: Record<string, unknown>[] }).threads;
    expect(threads[0]).toEqual(legacy.reviewThreads.threads[0]);
    expect(threads[1]).toMatchObject({ id: sent.thread, kind: "message", filePath: "(message)", session: "s" });
    expect(reviewComments(issue).comments.map((card) => card.id)).toEqual(["t1"]);
    expect(commentSummary(issue)).toMatchObject({ open: 1 });
    expect(taskMessages(issue).map((message) => message.thread)).toEqual([sent.thread]);
    // A review-only registry reads no messages.
    expect(taskMessages({ id: issue.id, comments: issue.comments, metadata: legacy })).toEqual([]);
  });
});
