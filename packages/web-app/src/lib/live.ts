/**
 * The live channel (W11): one WebSocket to `tk web`'s `/ws`, reconnecting with
 * back-off, that invalidates the TanStack Query keys of the project each
 * message names.
 *
 * Messages (JSON, server to client):
 *   {type:"hello",    project, projects, seq}   on connect (project = the server's active one)
 *   {type:"watching", project, seq}             ack of a `watch` request
 *   {type:"error",    project, message}
 *   {project, seq, type, at, issueId?, counts?, data?}   a task event; `type` is the event-log line type
 * Client to server: {type:"watch", project} opens a project the server has not served yet.
 * `project` is always a workspace key; a merged cross-project stream (step 1.4) reuses this shape.
 */
import type { QueryClient } from "@tanstack/react-query";
import { useUi } from "@/store/ui";

export interface LiveEvent {
  readonly project: string;
  readonly seq: number;
  readonly type: string;
  readonly issueId?: string;
}

export const isLiveEvent = (value: unknown): value is LiveEvent => {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v["project"] === "string" && typeof v["seq"] === "number" && typeof v["type"] === "string";
};

/** `{project, type:"review", id, reason}`: a task's worktree or branch moved (no `seq`: it is not a log line). */
export interface ReviewFrame {
  readonly project: string;
  readonly type: "review";
  readonly id: string;
  readonly reason: "worktree" | "branch";
}

export const isReviewFrame = (value: unknown): value is ReviewFrame => {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return v["type"] === "review" && typeof v["project"] === "string" && typeof v["id"] === "string";
};

/** A review frame re-reads that task's review data only (`review.get` / `review.taskview`), never the whole project. */
export const invalidateForReview = (client: QueryClient, frame: ReviewFrame): void => {
  for (const method of ["review.taskview", "review.get"]) {
    void client.invalidateQueries({ queryKey: ["rpc", frame.project, method, { id: frame.id }] });
  }
};

/** Invalidate everything cached for the message's project (plus the project-less cache, which the server answers from its active workspace). */
export const invalidateFor = (client: QueryClient, event: LiveEvent, activeProject: string | null): void => {
  void client.invalidateQueries({ queryKey: ["rpc", event.project] });
  if (activeProject === event.project) void client.invalidateQueries({ queryKey: ["rpc", ""] });
};

export interface LiveOptions {
  readonly url?: string;
  readonly WebSocketImpl?: typeof WebSocket;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
}

const defaultUrl = (): string => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;

export interface Live {
  /** Ask the server to watch a project (re-sent on every reconnect). */
  readonly watch: (project: string) => void;
  readonly stop: () => void;
}

/** Starts the connection. */
export const connectLive = (client: QueryClient, options: LiveOptions = {}): Live => {
  const Impl = options.WebSocketImpl ?? WebSocket;
  const base = options.baseDelayMs ?? 500;
  const max = options.maxDelayMs ?? 15_000;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let stopped = false;
  let activeProject: string | null = null;
  const watched = new Set<string>();
  const set = useUi.getState().setConnection;

  const open = (): void => {
    set("connecting");
    const ws = new Impl(options.url ?? defaultUrl());
    socket = ws;
    ws.onopen = () => {
      attempt = 0;
      set("open");
      for (const project of watched) ws.send(JSON.stringify({ type: "watch", project }));
      // Events may have been missed while disconnected: refresh everything once.
      void client.invalidateQueries({ queryKey: ["rpc"] });
    };
    ws.onmessage = (message) => {
      let data: unknown;
      try { data = JSON.parse(String(message.data)); } catch { return; }
      if (data !== null && typeof data === "object" && (data as { type?: unknown }).type === "hello") {
        const project = (data as { project?: unknown }).project;
        if (typeof project === "string") activeProject = project;
        return;
      }
      if (isReviewFrame(data)) { invalidateForReview(client, data); return; }
      if (isLiveEvent(data)) invalidateFor(client, data, activeProject);
    };
    ws.onclose = () => {
      socket = null;
      if (stopped) return;
      set("closed");
      attempt += 1;
      timer = setTimeout(open, Math.min(max, base * 2 ** (attempt - 1)));
    };
    ws.onerror = () => { ws.close(); };
  };
  open();
  return {
    watch: (project) => {
      if (watched.has(project)) return;
      watched.add(project);
      if (socket?.readyState === Impl.OPEN) socket.send(JSON.stringify({ type: "watch", project }));
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      socket?.close();
      set("closed");
    },
  };
};
