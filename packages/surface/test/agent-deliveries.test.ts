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
