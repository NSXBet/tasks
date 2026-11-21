import { watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { EVENTS_FILE, lastEventSeq, readEvents, type TaskEvent } from './log.js';
import { normalizeKinds, toWatchEvent } from './query.js';
import { listWorkspaces, registryDir, registryPath } from '../registry.js';
import type { WatchEvent } from '../watch/protocol.js';

/**
 * Cross-project event stream: one tail over every registered workspace's
 * `.tasks/events.jsonl`, each event tagged with its workspace key and path.
 *
 * - `seq` stays the workspace's own log seq; ordering across workspaces is by
 *   event time within a delivered batch (per-workspace order is never
 *   reordered), and `(project, seq)` is the identity. The resume cursor is a
 *   map `key → last delivered seq` ({@link MergedCursor}).
 * - Watching reuses the single-log mechanism: one `fs.watch` per workspace
 *   tasks dir, one on the registry dir; a wake reads only the logs that
 *   changed. A slow timer is the fallback and re-checks each log's last seq
 *   (a 64 KiB tail read), so idle cost is one cheap stat-sized read per
 *   workspace per tick, never a full parse.
 * - The registry is re-read on every wake: workspaces registered later join
 *   (replayed from seq 0, since everything in them is new to the subscriber),
 *   removed ones are dropped, unreadable ones are reported in `skipped` and
 *   retried.
 */

/** Resume cursor: workspace key → last delivered seq. */
export type MergedCursor = Readonly<Record<string, number>>;

/** A log line as delivered by the merged tail: the single-workspace {@link WatchEvent} plus its origin. */
export interface ProjectEvent extends WatchEvent {
  /** Registry key of the originating workspace. */
  readonly project: string;
  /** Absolute workspace root. */
  readonly path: string;
  /** The log line's `type` (same value as `kind`). */
  readonly type: TaskEvent['type'];
}

/** A registered workspace the tail cannot read right now. */
export interface MergedSkip {
  readonly key: string;
  readonly path: string;
  readonly error: { readonly kind: string; readonly message: string };
}

export interface MergedTailOptions {
  /** Limit to these registry keys (unknown keys are ignored). */
  readonly workspaces?: readonly string[];
  /**
   * Resume cursor. Omitted: live only (each workspace starts at its log end).
   * Given: a workspace present in the map resumes after its seq; one absent
   * from it replays from seq 0.
   */
  readonly after?: MergedCursor;
  /** Event types or legacy aliases (see `normalizeKinds`). */
  readonly kinds?: readonly string[];
  /** Issue ids (workspace-local). */
  readonly ids?: readonly string[];
  /** Fallback poll ceiling (default 2000 ms). */
  readonly pollMs?: number;
  /** Environment for registry lookup (default `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
  /** Called with each batch, ordered across workspaces by event time. */
  readonly onEvents: (events: readonly ProjectEvent[]) => void | Promise<void>;
  /** Called whenever the set of unreadable workspaces changes. */
  readonly onSkipped?: (skipped: readonly MergedSkip[]) => void;
}

export interface MergedTailHandle {
  stop(): void;
  /** Resolves once the tail loop has exited (after stop()). */
  readonly done: Promise<void>;
  /** Resolves once the start cursors are pinned: events written after this are delivered. */
  readonly ready: Promise<void>;
  /** Last delivered (or pinned) seq per followed workspace. */
  cursor(): MergedCursor;
  /** Workspaces currently unreadable. */
  skipped(): readonly MergedSkip[];
}

interface Followed {
  readonly key: string;
  readonly path: string;
  readonly tasksDir: string;
  last: number;
  watcher: FSWatcher | null;
  dirty: boolean;
}

const BATCH_LIMIT = 500;

/** k-way merge by event time; ties and per-workspace order keep log order. */
const mergeByTime = (lists: readonly (readonly ProjectEvent[])[]): ProjectEvent[] => {
  const heads = lists.map(() => 0);
  const out: ProjectEvent[] = [];
  for (;;) {
    let best = -1;
    for (let i = 0; i < lists.length; i += 1) {
      const head = lists[i]![heads[i]!];
      if (head === undefined) continue;
      if (best === -1 || head.at < lists[best]![heads[best]!]!.at) best = i;
    }
    if (best === -1) return out;
    out.push(lists[best]![heads[best]!]!);
    heads[best]! += 1;
  }
};

export const mergedTail = (options: MergedTailOptions): MergedTailHandle => {
  const env = options.env ?? process.env;
  const pollMs = options.pollMs ?? 2_000;
  const kinds = normalizeKinds(options.kinds as never);
  const filter = options.workspaces === undefined ? null : new Set(options.workspaces);
  const controller = new AbortController();
  const followed = new Map<string, Followed>();
  const skippedBy = new Map<string, MergedSkip>();
  let skippedSig = '';
  let wake: (() => void) | null = null;
  let registryWatcher = null as FSWatcher | null;
  let firstSync = true;

  const poke = (): void => { const w = wake; wake = null; w?.(); };

  const openWatcher = (ws: Followed): void => {
    try {
      ws.watcher = watch(ws.tasksDir, { persistent: false }, (_event, filename) => {
        if (filename === null || filename === undefined || String(filename) === EVENTS_FILE) { ws.dirty = true; poke(); }
      });
      ws.watcher.on('error', () => { /* the fallback timer covers it */ });
    } catch { ws.watcher = null; }
  };
  const drop = (ws: Followed): void => {
    try { ws.watcher?.close(); } catch { /* already closed */ }
    followed.delete(ws.key);
  };

  const reportSkipped = (): void => {
    const list = [...skippedBy.values()];
    const sig = JSON.stringify(list.map((s) => [s.key, s.error.message]));
    if (sig === skippedSig) return;
    skippedSig = sig;
    options.onSkipped?.(list);
  };

  /** Reconcile the followed set with the registry. */
  const sync = async (): Promise<void> => {
    const registered = (await listWorkspaces(env)).filter((w) => filter === null || filter.has(w.key));
    const live = new Set(registered.map((w) => w.key));
    for (const ws of [...followed.values()]) if (!live.has(ws.key)) drop(ws);
    for (const key of [...skippedBy.keys()]) if (!live.has(key)) skippedBy.delete(key);
    for (const w of registered) {
      const have = followed.get(w.key);
      if (have !== undefined && have.path === w.path) continue;
      if (have !== undefined) drop(have);
      const tasksDir = join(w.path, '.tasks');
      try {
        const end = await lastEventSeq(tasksDir);
        // A cursor entry wins; with no cursor at all, workspaces present at start begin at the log end
        // (live only) and ones that join later replay from 0. A cursor map replays the keys it lacks.
        const start = options.after?.[w.key] ?? (firstSync && options.after === undefined ? end : 0);
        const ws: Followed = { key: w.key, path: w.path, tasksDir, last: start, watcher: null, dirty: true };
        // A workspace folder that vanished or lost `.tasks/` is unreadable, not empty.
        await readEventsProbe(tasksDir);
        openWatcher(ws);
        followed.set(w.key, ws);
        skippedBy.delete(w.key);
      } catch (cause) {
        skippedBy.set(w.key, {
          key: w.key, path: w.path,
          error: { kind: 'root_invalid', message: cause instanceof Error ? cause.message : String(cause) },
        });
      }
    }
    firstSync = false;
    reportSkipped();
  };

  const collect = async (ws: Followed, force: boolean): Promise<ProjectEvent[]> => {
    if (!ws.dirty && !force) return [];
    ws.dirty = false;
    if (force && (await lastEventSeq(ws.tasksDir)) <= ws.last) return [];
    const lines = await readEvents(ws.tasksDir, { after: ws.last, limit: BATCH_LIMIT });
    if (lines.length >= BATCH_LIMIT) ws.dirty = true; // backlog: come straight back
    const fresh = lines.filter((line) => line.seq > ws.last);
    if (fresh.length === 0) return [];
    ws.last = fresh[fresh.length - 1]!.seq;
    return fresh
      .filter((line) => (kinds === undefined || kinds.includes(line.type))
        && (options.ids === undefined || (line.task !== undefined && options.ids.includes(line.task))))
      .map((line) => ({ ...toWatchEvent(line), project: ws.key, path: ws.path, type: line.type }));
  };

  /** Resolves 'timer' after `ms`, 'poke' when a watcher fires, 'abort' on stop. */
  const sleep = (ms: number): Promise<'timer' | 'poke' | 'abort'> => new Promise((resolve) => {
    const finish = (why: 'timer' | 'poke' | 'abort'): void => { clearTimeout(timer); wake = null; resolve(why); };
    const timer = setTimeout(() => finish('timer'), ms);
    wake = () => finish('poke');
    controller.signal.addEventListener('abort', () => finish('abort'), { once: true });
  });

  let registryDirty = false;
  const ready = (async () => {
    try {
      registryWatcher = watch(registryDir(env), { persistent: false }, (_event, filename) => {
        if (filename === null || filename === undefined || registryPath(env).endsWith(String(filename))) { registryDirty = true; poke(); }
      });
      registryWatcher.on('error', () => { /* the fallback timer covers it */ });
    } catch { registryWatcher = null; }
    await sync();
  })();

  const done = (async () => {
    await ready;
    let checkAll = false;
    while (!controller.signal.aborted) {
      try {
        if (registryDirty || checkAll) { registryDirty = false; await sync(); }
        const lists = await Promise.all([...followed.values()].map((ws) => collect(ws, checkAll).catch(() => [] as ProjectEvent[])));
        const batch = mergeByTime(lists.filter((l) => l.length > 0));
        if (batch.length > 0 && !controller.signal.aborted) await options.onEvents(batch);
      } catch { /* transient: retry on next wake */ }
      checkAll = false;
      if (controller.signal.aborted) break;
      if (registryDirty || [...followed.values()].some((ws) => ws.dirty)) continue;
      const why = await sleep(pollMs);
      // The timer is the fallback: re-sync the registry and re-check every log's last seq.
      checkAll = why === 'timer';
    }
    for (const ws of [...followed.values()]) drop(ws);
    try { registryWatcher?.close(); } catch { /* closed */ }
  })();

  return {
    stop: () => { controller.abort(); poke(); },
    done,
    ready,
    cursor: () => Object.fromEntries([...followed.values()].map((ws) => [ws.key, ws.last])),
    skipped: () => [...skippedBy.values()],
  };
};

/** Throws when `<tasksDir>` is not readable as a directory. */
const readEventsProbe = async (tasksDir: string): Promise<void> => {
  const { stat } = await import('node:fs/promises');
  const info = await stat(tasksDir);
  if (!info.isDirectory()) throw new Error(`not a tasks workspace: ${tasksDir}`);
};
