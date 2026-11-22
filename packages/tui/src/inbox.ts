import { connectOrSpawn, type RpcClient } from "@tasks/daemon";
import type { FanoutEnvelope, InboxMessageLike, InboxReviewLike } from "@tasks/surface";
import type { AnswerParams, Message } from "./messages.js";

/**
 * The Inbox's data source: the cross-project list and live stream, both
 * assembled in the daemon (rootless `issue.list` fan-out, rootless
 * `events.subscribe`). The TUI otherwise reads its one workspace in-process;
 * this is its only daemon client use.
 */
export interface InboxWorkspace { readonly key: string; readonly path: string }

export interface InboxSource {
  /** The machine-level registry (`workspaces.list`). */
  readonly workspaces: () => Promise<readonly InboxWorkspace[]>;
  /** Open and answered agent messages of every registered workspace (`message.inbox {all, answered}` without a root). */
  readonly messages: () => Promise<FanoutEnvelope<readonly InboxMessageLike[]>>;
  /** The ready-to-review tasks of every registered workspace (`issue.list {status: ready-to-review}` without a root). */
  readonly reviews: () => Promise<FanoutEnvelope<readonly InboxReviewLike[]>>;
  /** One task's messages (`message.list`), over a client rooted at the project (any registered project, not only the TUI's own). */
  readonly thread: (path: string, id: string) => Promise<readonly Message[]>;
  /** One reply (`message.answer`) on a task of the project at `path`. */
  readonly answer: (path: string, params: AnswerParams) => Promise<void>;
  /**
   * Cross-project event stream: `onChange` fires for every event; the cursor
   * map is kept and replayed after a reconnect. Returns a stop function.
   */
  readonly subscribe: (onChange: () => void) => () => void;
  readonly close: () => void;
}

const SUBSCRIPTION = "tui-inbox";
const RECONNECT_MS = 1000;

/** Daemon-backed source: connects lazily (spawning the daemon when none runs) and reconnects the stream with its cursor. */
export const daemonInboxSource = (): InboxSource => {
  let client: Promise<RpcClient> | null = null;
  let closed = false;
  const listeners = new Set<() => void>();
  /** `{ <key>: <last seq seen> }`: resumes the stream after a reconnect without losing events. */
  const cursor: Record<string, number> = {};
  let streaming = false;
  /** One rooted client per project a thread was opened in (message.list / message.answer carry a root). */
  const rooted = new Map<string, Promise<RpcClient>>();
  const rootedClient = (path: string): Promise<RpcClient> => {
    let existing = rooted.get(path);
    if (existing === undefined) {
      existing = connectOrSpawn(path, { onClose: () => { rooted.delete(path); } }).catch((error: unknown) => { rooted.delete(path); throw error; });
      rooted.set(path, existing);
    }
    return existing;
  };
  let retry: ReturnType<typeof setTimeout> | undefined;

  const connect = (): Promise<RpcClient> => {
    client ??= connectOrSpawn(undefined, {
      onEvent: (_subscription, event) => {
        const tagged = event as { project?: string; seq?: number };
        if (tagged.project !== undefined && typeof tagged.seq === "number") {
          cursor[tagged.project] = Math.max(cursor[tagged.project] ?? 0, tagged.seq);
        }
        for (const listener of listeners) listener();
      },
      onClose: () => {
        client = null;
        if (!closed && streaming) scheduleResubscribe();
      },
    }).catch((error: unknown) => { client = null; throw error; });
    return client;
  };

  const resubscribe = async (after: boolean): Promise<void> => {
    const rpc = await connect();
    await rpc.call("events.subscribe", { subscription: SUBSCRIPTION, ...(after ? { after: { ...cursor } } : {}) });
  };

  const scheduleResubscribe = (): void => {
    clearTimeout(retry);
    retry = setTimeout(() => {
      if (closed || !streaming) return;
      // Resume from the cursor, then tell listeners to re-read what they may have missed.
      resubscribe(true).then(() => { for (const listener of listeners) listener(); }, scheduleResubscribe);
    }, RECONNECT_MS);
    retry.unref?.();
  };

  return {
    workspaces: async () => {
      const value = (await (await connect()).call("workspaces.list")) as { workspaces: readonly InboxWorkspace[] };
      return value.workspaces;
    },
    messages: async () => (await (await connect()).call("message.inbox", { all: true, answered: true })) as FanoutEnvelope<readonly InboxMessageLike[]>,
    reviews: async () => (await (await connect()).call("issue.list", { status: "ready-to-review" })) as FanoutEnvelope<readonly InboxReviewLike[]>,
    thread: async (path, id) => ((await (await rootedClient(path)).call("message.list", { id })) as { messages: readonly Message[] }).messages,
    answer: async (path, params) => { await (await rootedClient(path)).call("message.answer", { ...params }); },
    subscribe: (onChange) => {
      listeners.add(onChange);
      if (!streaming) {
        streaming = true;
        resubscribe(false).catch(scheduleResubscribe);
      }
      return () => { listeners.delete(onChange); };
    },
    close: () => {
      closed = true;
      clearTimeout(retry);
      void client?.then((rpc) => rpc.close(), () => {});
      for (const entry of rooted.values()) void entry.then((rpc) => rpc.close(), () => {});
      rooted.clear();
    },
  };
};
