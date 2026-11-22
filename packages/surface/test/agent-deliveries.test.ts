import { describe, expect, it } from "vitest";
import { addressToAgent, agentNoteBody, selectDeliveries } from "../src/events/agent-deliveries";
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
