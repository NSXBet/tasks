import { describe, expect, it } from "vitest";
import { addressToAgent, agentNoteBody, replyPath, replySessionOf, selectDeliveries } from "../src/events/agent-deliveries";
import type { TaskEvent } from "../src/events/log";

const ev = (seq: number, type: TaskEvent["type"], data: Record<string, unknown>, task = "t-1"): TaskEvent => ({ seq, host: "h", ts: "2026-11-22T00:00:00Z", task, type, actor: "yuri", data });
const finish = (seq: number, session: string, task = "t-1") => ev(seq, "task.status", { from: "in-progress", to: "ready-to-review", session }, task);
const note = (seq: number, body: string, task = "t-1") => ev(seq, "task.comment", { kind: "note", comment: `c${seq}`, author: "yuri", body }, task);

describe("agent notes", () => {
  it("agentNoteBody recognises the @agent marker and strips it", () => {
    expect(agentNoteBody("@agent please rebase")).toBe("please rebase");
    expect(agentNoteBody("  @Agent: also docs")).toBe("also docs");
    expect(agentNoteBody("@agents are nice")).toBeNull();
    expect(agentNoteBody("ask the @agent later")).toBeNull();
    expect(agentNoteBody("plain")).toBeNull();
  });

  it("addressToAgent prefixes once", () => {
    expect(addressToAgent("do it")).toBe("@agent do it");
    expect(addressToAgent("@agent do it")).toBe("@agent do it");
  });

  it("selectDeliveries turns addressed notes into note deliveries for the owning session only", () => {
    const events = [finish(1, "s1"), note(2, "just a remark"), note(3, "@agent bump the docs"), finish(4, "s2", "t-2"), note(5, "@agent for s2", "t-2")];
    const mine = selectDeliveries(events, "s1", 0);
    expect(mine.map((d) => [d.seq, d.kind, d.comment?.body])).toEqual([[3, "note", "bump the docs"]]);
    expect(selectDeliveries(events, "s2", 0).map((d) => d.seq)).toEqual([5]);
    expect(selectDeliveries(events, "s1", 3)).toEqual([]);
  });

  it("a note before the task was finished is not delivered", () => {
    expect(selectDeliveries([note(1, "@agent early"), finish(2, "s1")], "s1", 0)).toEqual([]);
  });
});

describe("answer deliveries", () => {
  const answer = (seq: number, session: string | null, task = "t-1") => ev(seq, "task.comment", {
    kind: "answer", comment: `tkr-m1:${seq}`, thread: "m1", session, author: "yuri", body: "Q1: yes", message: "Ship?",
    questions: [{ key: "q1", kind: "single", prompt: "Ship?", choices: ["yes", "no"], answer: ["yes"] }, { key: "q2", kind: "text", prompt: "Why?", answer: null }],
    note: "go",
  }, task);

  it("goes to the session that asked, whoever finished the task, once past the cursor", () => {
    const events = [finish(1, "finisher"), answer(2, "asker")];
    const mine = selectDeliveries(events, "asker", 0);
    expect(mine).toEqual([{ seq: 2, task: "t-1", kind: "answer", at: "2026-11-22T00:00:00Z", actor: "yuri", answer: {
      thread: "m1", comment: "tkr-m1:2", message: "Ship?", note: "go",
      questions: [{ key: "q1", kind: "single", prompt: "Ship?", choices: ["yes", "no"], answer: ["yes"] }, { key: "q2", kind: "text", prompt: "Why?", answer: null }],
    } }]);
    expect(selectDeliveries(events, "finisher", 0)).toEqual([]);
    expect(selectDeliveries(events, "asker", 2)).toEqual([]);
  });

  it("a message sent without a session falls back to the task's owner", () => {
    const events = [finish(1, "owner"), answer(2, null)];
    expect(selectDeliveries(events, "owner", 0).map((d) => d.kind)).toEqual(["answer"]);
  });

  it("the message itself is never delivered", () => {
    const sent = ev(2, "task.comment", { kind: "message", thread: "m1", session: "asker", body: "Ship?" });
    expect(selectDeliveries([finish(1, "asker"), sent], "asker", 0)).toEqual([]);
  });
});

describe("notes on a session's last reply", () => {
  const sent = (seq: number, file: string, task = "t-1") => ev(seq, "task.comment", { kind: "review", to: "sent", comment: `c${seq}`, file, line: 1, body: "why?", annotation: { kind: "comment", quote: "the reply", endLine: null } }, task);

  it("goes to the session named in the path, not the finishing session", () => {
    const events = [finish(1, "finisher"), sent(2, "tk:reply:replier:uuid-1"), sent(3, "docs/a.md")];
    expect(selectDeliveries(events, "replier", 0).map((d) => [d.seq, d.comment?.file])).toEqual([[2, "tk:reply:replier:uuid-1"]]);
    expect(selectDeliveries(events, "finisher", 0).map((d) => d.seq)).toEqual([3]);
  });

  it("works on a task nobody finished, and replySessionOf reads the path", () => {
    expect(selectDeliveries([sent(1, "tk:reply:solo:u")], "solo", 0).map((d) => d.seq)).toEqual([1]);
    expect(replySessionOf(replyPath("a-b", "u1"))).toBe("a-b");
    expect(replySessionOf("tk:description")).toBeNull();
    expect(replySessionOf("tk:reply:")).toBeNull();
  });
});

describe("diff notes in deliveries", () => {
  const sent = (seq: number, annotation: Record<string, unknown> | undefined) =>
    ev(seq, "task.comment", { kind: "review", comment: `c${seq}`, to: "sent", file: "src/a.ts", line: 3, location: "src/a.ts:3-4", body: "why?", ...(annotation === undefined ? {} : { annotation }) });

  it("keeps the side and scope of a note on diff lines, a file or the whole change", () => {
    const events = [finish(1, "s1"), sent(2, { kind: "comment", quote: "NEW_C;", endLine: 4, side: "new" }), sent(3, { kind: "delete", quote: "", endLine: null, side: "new", scope: "file" }), sent(4, { kind: "comment", quote: "q", endLine: null })];
    const got = selectDeliveries(events, "s1", 0).map((delivery) => delivery.comment?.annotation);
    expect(got).toEqual([
      { kind: "comment", quote: "NEW_C;", endLine: 4, side: "new" },
      { kind: "delete", quote: "", endLine: null, side: "new", scope: "file" },
      { kind: "comment", quote: "q", endLine: null },
    ]);
  });
});

describe("annotator gate deliveries (tk annotate --session / --gate)", () => {
  const gate = (seq: number, data: Record<string, unknown>, task = "t-1") => ev(seq, "task.comment", { kind: "gate", author: "yuri", body: "annotator gate", ...data }, task);
  const status = (seq: number, to: string, task = "t-1") => ev(seq, "task.status", { from: "in-progress", to }, task);

  it("the gating session owns the task from the open event on, and gets the verdict and the decision", () => {
    const events = [finish(1, "agent"), gate(2, { phase: "open", session: "gater", gate: true }), status(3, "approved"), gate(4, { phase: "decision", session: "gater", decision: "approved" })];
    expect(selectDeliveries(events, "gater", 0).map((d) => [d.seq, d.kind, d.gate?.decision])).toEqual([[3, "approved", undefined], [4, "gate", "approved"]]);
    expect(selectDeliveries(events, "agent", 0)).toEqual([]);
  });

  it("an open event alone delivers nothing; a dismissal is recorded, never delivered; an approval before the open is the finisher's", () => {
    expect(selectDeliveries([gate(1, { phase: "open", session: "s" })], "s", 0)).toEqual([]);
    expect(selectDeliveries([gate(1, { phase: "open", session: "s" }), gate(2, { phase: "decision", session: "s", decision: "dismissed" })], "s", 0)).toEqual([]);
    expect(selectDeliveries([finish(1, "agent"), status(2, "approved"), gate(3, { phase: "open", session: "s" })], "s", 0)).toEqual([]);
  });

  it("recordGate appends the two events the selector reads", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { readEvents } = await import("../src/events/log");
    const { recordGate } = await import("../src/events/agent-deliveries");
    const dir = mkdtempSync(join(tmpdir(), "tk-gate-"));
    try {
      await recordGate(dir, { task: "t-1", session: "s", phase: "open", gate: true }, "yuri");
      await recordGate(dir, { task: "t-1", session: "s", phase: "decision", decision: "annotated" }, "yuri");
      const events = await readEvents(dir);
      expect(events.map((event) => [event.type, event.data["phase"], event.data["decision"]])).toEqual([["task.comment", "open", undefined], ["task.comment", "decision", "annotated"]]);
      expect(selectDeliveries(events, "s", 0).map((d) => [d.kind, d.gate?.decision])).toEqual([["gate", "annotated"]]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
