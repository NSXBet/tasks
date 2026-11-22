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
 * `project` is always a workspace key. The server also forwards the cross-project stream (every registered
 * project, same shape), so events of projects the page never named arrive too; only those the page follows
 * (its address, a bundle, the server's own) raise toasts, except a new agent message, which toasts from anywhere.
 */
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "@/store/toast";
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

/**
 * Invalidate everything cached for the message's project (plus the project-less cache, which the server answers
 * from its active workspace, and the all-projects cache `["rpc", "*"]`, which every project feeds: the Inbox).
 */
export const invalidateFor = (client: QueryClient, event: LiveEvent, activeProject: string | null): void => {
  void client.invalidateQueries({ queryKey: ["rpc", event.project] });
  void client.invalidateQueries({ queryKey: ["rpc", "*"] });
  if (activeProject === event.project) void client.invalidateQueries({ queryKey: ["rpc", ""] });
};

const clip = (text: unknown, max: number): string => {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/**
 * The toast a task event earns (inventory section 3, live frames): a task moving to ready-to-review, approved
 * or rejected; a note; a newly opened review comment. Review comments sent to the agent return `"sent"`:
 * they are counted per burst ("N review comment(s) sent"), see {@link liveToasts}. Null: no toast.
 */
export const taskToast = (event: LiveEvent & { readonly data?: Record<string, unknown> }): string | "sent" | null => {
  const id = event.issueId ?? null;
  if (id === null) return null;
  const data = event.data !== null && typeof event.data === "object" ? event.data : {};
  if (event.type === "task.status") {
    if (data["to"] === "ready-to-review") return `${id} ready for review`;
    if (data["to"] === "approved") return `${id} approved`;
    if (data["to"] === "rejected") return `${id} rejected`;
    return null;
  }
  if (event.type !== "task.comment") return null;
  if (data["kind"] === "message" && data["from"] === "agent") {
    const questions = typeof data["questions"] === "number" ? data["questions"] : 0;
    return `${id} · ${clip(data["author"] ?? "agent", 40)} ${questions > 0 ? `asks ${questions} question${questions === 1 ? "" : "s"}` : "sent a message"}`;
  }
  if (data["kind"] === "note") return `${id} · ${clip(data["author"] ?? data["actor"] ?? "someone", 40)}: ${clip(data["body"], 80)}`;
  if (data["kind"] === "review" && data["to"] === "sent") return "sent";
  if (data["kind"] === "review" && data["to"] === "open" && data["from"] !== "open") {
    const at = typeof data["location"] === "string" && data["location"] !== ""
      ? data["location"]
      : typeof data["file"] === "string" ? data["file"] + (typeof data["line"] === "number" ? `:${data["line"]}` : "") : "the task";
    return `${id} · review comment at ${clip(at, 80)}`;
  }
  return null;
};

/** Turns events into toasts; "sent" events of one 100 ms burst collapse into one `N review comment(s) sent` per task. */
export const liveToasts = (push: (text: string) => void = (text) => toast(text)) => {
  let burst: Map<string, number> | null = null;
  return (event: LiveEvent & { readonly data?: Record<string, unknown> }): void => {
    const note = taskToast(event);
    if (note === null) return;
    if (note !== "sent") { push(note); return; }
    const id = event.issueId!;
    if (burst === null) {
      const counts = new Map<string, number>();
      burst = counts;
      setTimeout(() => {
        burst = null;
        for (const [task, n] of counts) push(`${task} · ${n} review comment${n === 1 ? "" : "s"} sent`);
      }, 100);
    }
    burst.set(id, (burst.get(id) ?? 0) + 1);
  };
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
  const notify = liveToasts();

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
      if (isLiveEvent(data)) {
        invalidateFor(client, data, activeProject);
        // Toasts for the projects the page follows; a new agent message toasts from any project (the Inbox's news).
        const followed = data.project === activeProject || watched.has(data.project);
        const message = data.type === "task.comment" && (data as { data?: { kind?: unknown } }).data?.kind === "message";
        if (followed || message) notify(data);
      }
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
