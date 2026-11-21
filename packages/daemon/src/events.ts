import net from 'node:net';
import {
  lastEventSeq,
  mergedTail,
  normalizeKinds,
  type MergedCursor,
  type MergedTailHandle,
  runWatchLoop,
  type SurfaceStore,
  type WatchEvent,
  type WatchEventKind,
  type WatchSubscription,
} from '@tasks/surface';

/**
 * The daemon's events host: per-connection `events.subscribe` subscriptions.
 * Each subscription is a tail of the workspace event log
 * (`.tasks/events.jsonl`) through `runWatchLoop` — the daemon is not a broker:
 * writers append to the log in-process, and this host only forwards the lines
 * it reads. Each subscribing socket gets its own
 * loop (delivers ndjson event frames only to that socket); unsubscribing or
 * dropping the socket stops it. A loop that exhausts its error budget restarts
 * after a short delay while its socket lives. The global daemon serves every
 * workspace: each subscription names its `root` and the host leases a store
 * for it on demand.
 *
 * Without `root` a subscription is the cross-project stream instead: one
 * `mergedTail` over every registered workspace (optionally narrowed by the
 * `workspaces` key filter), each event tagged with `project`/`path`.
 */

/** Restart delay for a subscription loop that died on its own. */
const RESTART_DELAY_MS = 1000;

/** The validated `events.subscribe` params. */
export interface EventsSubscribeParams extends Omit<WatchSubscription, 'after'> {
  /** Caller-chosen tag; replaces an existing subscription with the same tag. */
  readonly subscription: string;
  /** Workspace root this subscription watches. Omitted: the merged stream across every registered workspace. */
  readonly root?: string;
  /** Rooted: replay lines with seq > after. Rootless: a cursor map `{ <key>: <seq> }` (see `MergedCursor`). */
  readonly after?: number | MergedCursor;
  /** Rootless only: limit the merged stream to these registry keys. */
  readonly workspaces?: readonly string[];
}

/** One live subscription: its tag, params, stop flag, and loop lifecycle. */
interface DaemonWatch {
  readonly params: EventsSubscribeParams;
  stopping: boolean;
  restartTimer: NodeJS.Timeout | undefined;
  /** Cursor: the pinned start seq, then the last delivered seq (restart resumes here). */
  lastSeq: number | undefined;
  /** Rootless subscriptions: the live merged tail, whose cursor map a restart resumes from. */
  merged?: MergedTailHandle;
  mergedCursor?: MergedCursor;
}

export interface EventsHost {
  /** Starts (or replaces) a subscription for a socket; resolves once its start cursor is pinned. */
  readonly subscribe: (socket: net.Socket, params: EventsSubscribeParams) => Promise<void>;
  /** Stops one subscription (tag) on a socket; all when the tag is omitted. */
  readonly unsubscribe: (socket: net.Socket, subscription?: string) => void;
  /** Stops every subscription owned by a dropped socket. */
  readonly drop: (socket: net.Socket) => void;
  /** Stops every subscription (daemon shutdown). */
  readonly stopAll: () => void;
  /** Number of live subscriptions; > 0 pins the daemon against idle exit. */
  readonly count: () => number;
}

export const createEventsHost = (storeFor: (root: string) => Promise<SurfaceStore>): EventsHost => {
  const bySocket = new Map<net.Socket, Map<string, DaemonWatch>>();

  /** Schedules a fresh loop for a subscription whose loop exited on its own; it resumes after the last delivered seq. */
  const scheduleRestart = (socket: net.Socket, watch: DaemonWatch): void => {
    if (watch.stopping || socket.destroyed || !socket.writable) return;
    watch.restartTimer = setTimeout(() => {
      if (watch.stopping || socket.destroyed || !socket.writable) return;
      const subs = bySocket.get(socket);
      if (subs === undefined) return;
      const resumed: EventsSubscribeParams = watch.params.root === undefined
        ? (watch.mergedCursor === undefined ? watch.params : { ...watch.params, after: watch.mergedCursor })
        : (watch.lastSeq === undefined ? watch.params : { ...watch.params, after: watch.lastSeq as number });
      subs.set(watch.params.subscription, start(socket, resumed).watch);
    }, RESTART_DELAY_MS);
    watch.restartTimer.unref?.();
  };

  /**
   * Starts one log tail. `ready` resolves once the start cursor is pinned
   * (`params.after`, else the log's current end), so a write made after the
   * subscribe reply is always delivered.
   */
  const start = (socket: net.Socket, params: EventsSubscribeParams): { readonly watch: DaemonWatch; readonly ready: Promise<void> } => {
    const watch: DaemonWatch = { params, stopping: false, restartTimer: undefined, lastSeq: undefined };
    if (params.root === undefined) return startMerged(socket, params, watch);
    const root = params.root;
    const rootedAfter = typeof params.after === 'number' ? params.after : undefined;
    const pinned = storeFor(root).then(async (store) => {
      watch.lastSeq = rootedAfter ?? await lastEventSeq(store.tasksDir);
      return store;
    });
    void pinned
      .then((store) =>
        runWatchLoop(
          store,
          { ...params, after: undefined, ...(watch.lastSeq === undefined ? {} : { after: watch.lastSeq }) } as WatchSubscription,
          (event: WatchEvent) => {
            watch.lastSeq = event.seq;
            if (watch.stopping || socket.destroyed || !socket.writable) return;
            socket.write(`${JSON.stringify({ v: 1, subscription: params.subscription, event })}\n`);
          },
          () => watch.stopping,
        ),
      )
      .then(
        // Loop exited cleanly (shouldStop never set — socket outlived it) or
        // with a thrown error: either way, restart while the socket lives. A
        // dropped socket ends the subscription instead.
        () => scheduleRestart(socket, watch),
        () => scheduleRestart(socket, watch),
      );
    return { watch, ready: pinned.then(() => undefined, () => undefined) };
  };

  /** The rootless subscription: one merged tail; the start cursors are pinned before `ready` resolves. */
  const startMerged = (socket: net.Socket, params: EventsSubscribeParams, watch: DaemonWatch): { readonly watch: DaemonWatch; readonly ready: Promise<void> } => {
    const after = typeof params.after === 'object' ? params.after : undefined;
    const tail = mergedTail({
      ...(params.workspaces === undefined ? {} : { workspaces: params.workspaces }),
      ...(after === undefined ? {} : { after }),
      ...(params.kinds === undefined ? {} : { kinds: params.kinds }),
      ...(params.ids === undefined ? {} : { ids: params.ids }),
      ...(params.interval === undefined ? {} : { pollMs: params.interval }),
      onEvents: (batch) => {
        watch.mergedCursor = tail.cursor();
        if (watch.stopping || socket.destroyed || !socket.writable) return;
        for (const event of batch) socket.write(`${JSON.stringify({ v: 1, subscription: params.subscription, event })}\n`);
      },
      onSkipped: (skipped) => {
        if (watch.stopping || socket.destroyed || !socket.writable) return;
        socket.write(`${JSON.stringify({ v: 1, subscription: params.subscription, skipped })}\n`);
      },
    });
    watch.merged = tail;
    void tail.ready.then(() => { watch.mergedCursor = tail.cursor(); });
    void tail.done.then(() => scheduleRestart(socket, watch), () => scheduleRestart(socket, watch));
    return { watch, ready: tail.ready.then(() => undefined, () => undefined) };
  };

  const stop = (watch: DaemonWatch): void => {
    watch.stopping = true;
    watch.merged?.stop();
    if (watch.restartTimer !== undefined) clearTimeout(watch.restartTimer);
  };

  return {
    subscribe: (socket, params) => {
      let subs = bySocket.get(socket);
      if (subs === undefined) {
        subs = new Map();
        bySocket.set(socket, subs);
      }
      const existing = subs.get(params.subscription);
      if (existing !== undefined) {
        stop(existing);
        subs.delete(params.subscription);
      }
      const started = start(socket, params);
      subs.set(params.subscription, started.watch);
      return started.ready;
    },
    unsubscribe: (socket, subscription) => {
      const subs = bySocket.get(socket);
      if (subs === undefined) return;
      for (const [tag, watch] of subs) {
        if (subscription !== undefined && tag !== subscription) continue;
        stop(watch);
        subs.delete(tag);
      }
      if (subs.size === 0) bySocket.delete(socket);
    },
    drop: (socket) => {
      const subs = bySocket.get(socket);
      if (subs === undefined) return;
      for (const watch of subs.values()) stop(watch);
      bySocket.delete(socket);
    },
    stopAll: () => {
      for (const subs of bySocket.values()) {
        for (const watch of subs.values()) stop(watch);
      }
      bySocket.clear();
    },
    count: () => {
      let total = 0;
      for (const subs of bySocket.values()) total += subs.size;
      return total;
    },
  };
};

/** Validates `events.subscribe` params; returns the error message or null. */
export const eventsSubscribeError = (params: unknown): string | null => {
  if (typeof params !== 'object' || params === null) return 'events.subscribe: params object required';
  const p = params as Partial<EventsSubscribeParams>;
  if (typeof p.subscription !== 'string' || p.subscription === '') return 'events.subscribe: subscription must be a non-empty string';
  if (p.root !== undefined && (typeof p.root !== 'string' || p.root === '')) return 'events.subscribe: root must be a non-empty workspace path';
  if (p.workspaces !== undefined) {
    if (p.root !== undefined) return 'events.subscribe: workspaces applies only to a rootless (merged) subscription';
    if (!Array.isArray(p.workspaces) || p.workspaces.some((k) => typeof k !== 'string' || k === '')) return 'events.subscribe: workspaces must be non-empty workspace keys';
  }
  if (p.kinds !== undefined) {
    if (!Array.isArray(p.kinds) || p.kinds.some((k) => typeof k !== 'string')) return 'events.subscribe: kinds must be an array of strings';
  }
  if (p.ids !== undefined) {
    if (!Array.isArray(p.ids) || p.ids.some((id) => typeof id !== 'string' || id === '')) return 'events.subscribe: ids must be non-empty strings';
  }
  if (p.label !== undefined && typeof p.label !== 'string') return 'events.subscribe: label must be a string';
  if (p.after !== undefined) {
    if (p.root === undefined) {
      const cursor = p.after as unknown;
      const isMap = typeof cursor === 'object' && cursor !== null && !Array.isArray(cursor)
        && Object.values(cursor).every((v) => typeof v === 'number' && Number.isInteger(v) && v >= 0);
      if (!isMap) return 'events.subscribe: without root, after must be a cursor map { <workspace key>: <seq> }';
    } else if (typeof p.after !== 'number' || !Number.isInteger(p.after) || p.after < 0) {
      return 'events.subscribe: after must be a non-negative integer';
    }
  }
  if (p.root === undefined && p.label !== undefined) return 'events.subscribe: label is not supported without root';
  if (p.interval !== undefined && (typeof p.interval !== 'number' || !Number.isInteger(p.interval) || p.interval <= 0)) {
    return 'events.subscribe: interval must be a positive integer';
  }
  return null;
};

/** Normalizes subscribed kinds at the daemon boundary: legacy names map through the alias table. */
export const asWatchKinds = (kinds: readonly string[] | undefined): WatchEventKind[] | undefined => normalizeKinds(kinds);
