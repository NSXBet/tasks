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
