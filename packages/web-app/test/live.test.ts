import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { connectLive, invalidateFor, isLiveEvent } from "../src/lib/live";

class FakeSocket {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = 1;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeSocket.instances.push(this); }
  send(data: string) { this.sent.push(data); }
  close() { this.onclose?.(); }
}

describe("live channel", () => {
  it("recognises the {project, seq, type} shape", () => {
    expect(isLiveEvent({ project: "p", seq: 3, type: "task.update" })).toBe(true);
    expect(isLiveEvent({ type: "hello" })).toBe(false);
  });

  it("invalidates the matching project's queries only, and reconnects after a drop", () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    client.setQueryData(["rpc", "p-1", "issue.show", { id: "a" }], 1);
    client.setQueryData(["rpc", "p-2", "issue.show", { id: "a" }], 2);
    const live = connectLive(client, { url: "ws://x/ws", WebSocketImpl: FakeSocket as unknown as typeof WebSocket, baseDelayMs: 10 });
    live.watch("p-1");
    const socket = FakeSocket.instances[0]!;
    socket.onopen?.();
    expect(socket.sent).toContain(JSON.stringify({ type: "watch", project: "p-1" }));
    // The mount-time refresh marks everything stale; re-seed to observe a single event.
    client.setQueryData(["rpc", "p-1", "issue.show", { id: "a" }], 1);
    client.setQueryData(["rpc", "p-2", "issue.show", { id: "a" }], 2);
    socket.onmessage?.({ data: JSON.stringify({ project: "p-1", seq: 5, type: "task.update", issueId: "a" }) });
    expect(client.getQueryState(["rpc", "p-1", "issue.show", { id: "a" }])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["rpc", "p-2", "issue.show", { id: "a" }])?.isInvalidated).toBe(false);
    socket.close();
    vi.advanceTimersByTime(20);
    expect(FakeSocket.instances).toHaveLength(2);
    live.stop();
    vi.useRealTimers();
  });

  it("an event for the server's active project also refreshes project-less queries", () => {
    const client = new QueryClient();
    client.setQueryData(["rpc", "", "board.get"], 1);
    invalidateFor(client, { project: "p-1", seq: 1, type: "task.update" }, "p-1");
    expect(client.getQueryState(["rpc", "", "board.get"])?.isInvalidated).toBe(true);
  });
});

describe("review frames", () => {
  it("a {project, type:'review', id} frame has no seq but still invalidates that project's queries", async () => {
    const { isReviewFrame } = await import("../src/lib/live");
    expect(isReviewFrame({ project: "p-1", type: "review", id: "tk-1", reason: "worktree" })).toBe(true);
    expect(isReviewFrame({ project: "p-1", type: "task.update", id: "tk-1" })).toBe(false);
    const client = new QueryClient();
    const live = connectLive(client, { url: "ws://x/ws", WebSocketImpl: FakeSocket as unknown as typeof WebSocket });
    const socket = FakeSocket.instances.at(-1)!;
    socket.onopen?.();
    client.setQueryData(["rpc", "p-1", "review.get", { id: "tk-1" }], 1);
    client.setQueryData(["rpc", "p-2", "review.get", { id: "tk-1" }], 2);
    socket.onmessage?.({ data: JSON.stringify({ project: "p-1", type: "review", id: "tk-1", reason: "branch" }) });
    expect(client.getQueryState(["rpc", "p-1", "review.get", { id: "tk-1" }])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["rpc", "p-2", "review.get", { id: "tk-1" }])?.isInvalidated).toBe(false);
    live.stop();
  });
});

describe("live toasts (inventory section 3)", () => {
  it("names review moments and collapses sent comments of one burst", async () => {
    const { taskToast, liveToasts } = await import("../src/lib/live");
    const e = (type: string, data: Record<string, unknown>, issueId = "tk-1") => ({ project: "p", seq: 1, type, issueId, data });
    expect(taskToast(e("task.status", { to: "ready-to-review" }))).toBe("tk-1 ready for review");
    expect(taskToast(e("task.status", { to: "approved" }))).toBe("tk-1 approved");
    expect(taskToast(e("task.status", { to: "rejected" }))).toBe("tk-1 rejected");
    expect(taskToast(e("task.status", { to: "closed" }))).toBeNull();
    expect(taskToast(e("task.comment", { kind: "note", author: "ana", body: "looks   good" }))).toBe("tk-1 · ana: looks good");
    expect(taskToast(e("task.comment", { kind: "review", to: "open", from: "none", location: "a.ts:3" }))).toBe("tk-1 · review comment at a.ts:3");
    expect(taskToast(e("task.comment", { kind: "review", to: "open", from: "open" }))).toBeNull();
    const pushed: string[] = [];
    const notify = liveToasts((text) => pushed.push(text));
    notify(e("task.comment", { kind: "review", to: "sent" }));
    notify(e("task.comment", { kind: "review", to: "sent" }));
    notify(e("task.status", { to: "approved" }, "tk-2"));
    expect(pushed).toEqual(["tk-2 approved"]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(pushed).toEqual(["tk-2 approved", "tk-1 · 2 review comments sent"]);
  });
});
