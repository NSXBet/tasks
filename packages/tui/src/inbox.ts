import { connectOrSpawn, type RpcClient } from "@tasks/daemon";
import type { FanoutEnvelope, InboxIssue } from "@tasks/surface";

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
  /** Every registered workspace's issues (`issue.list` without a root). */
  readonly list: () => Promise<FanoutEnvelope<readonly InboxIssue[]>>;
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
    list: async () => (await (await connect()).call("issue.list")) as FanoutEnvelope<readonly InboxIssue[]>,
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
    },
  };
};
