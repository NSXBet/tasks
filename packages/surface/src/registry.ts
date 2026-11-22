import { createHash } from 'node:crypto';
import { access, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { gitCommonDir, mainWorktreeRoot } from '@tasks/git';

/**
 * Machine-level workspace registry: the one place tk keeps state outside a
 * workspace's own `.tasks/`. A JSON list of every workspace root any tk
 * process has resolved, so cross-project views can enumerate them.
 *
 * Location: `$TK_STATE_DIR/workspaces.json`, else
 * `$XDG_STATE_HOME/tk/workspaces.json`, else `~/.local/state/tk/workspaces.json`.
 * Recording is best-effort — a registry failure never fails the user's command.
 */
export type RegisteredWorkspace = {
  readonly key: string;
  readonly path: string;
  /** ISO timestamp of the last tk process that resolved this root. */
  readonly lastSeen: string;
};

type RegistryFile = { readonly version: 1; readonly workspaces: readonly RegisteredWorkspace[] };

export const registryDir = (env: NodeJS.ProcessEnv = process.env): string => {
  if (env['TK_STATE_DIR']) return env['TK_STATE_DIR'];
  return join(env['XDG_STATE_HOME'] || join(homedir(), '.local', 'state'), 'tk');
};
export const registryPath = (env: NodeJS.ProcessEnv = process.env): string => join(registryDir(env), 'workspaces.json');

/** `<folder-name>-<6 hex of sha256(absolute root)>`: readable, stable across runs, distinct for same-named folders. */
export const workspaceKey = (root: string): string => {
  const abs = resolve(root);
  const hash = createHash('sha256').update(abs).digest('hex').slice(0, 6);
  return `${basename(abs) || 'root'}-${hash}`;
};

const parse = (text: string): RegisteredWorkspace[] => {
  try {
    const raw = JSON.parse(text) as { workspaces?: unknown };
    if (!Array.isArray(raw.workspaces)) return [];
    return raw.workspaces.filter((w): w is RegisteredWorkspace =>
      typeof w?.key === 'string' && typeof w?.path === 'string' && typeof w?.lastSeen === 'string');
  } catch { return []; }
};

/** Every registered workspace, most recently seen first. Missing or corrupt file reads as empty. */
export const listWorkspaces = async (env: NodeJS.ProcessEnv = process.env): Promise<readonly RegisteredWorkspace[]> => {
  let text: string;
  try { text = await readFile(registryPath(env), 'utf8'); } catch { return []; }
  return parse(text).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
};

const LOCK_STALE_MS = 10_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Cross-process mutex: `mkdir` is atomic; a lock older than LOCK_STALE_MS belongs to a dead process and is stolen. */
const withLock = async <T>(dir: string, fn: () => Promise<T>): Promise<T> => {
  const lock = join(dir, 'workspaces.lock');
  const deadline = Date.now() + 5_000;
  for (;;) {
    try { await mkdir(lock); break; } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try { if (Date.now() - (await stat(lock)).mtimeMs > LOCK_STALE_MS) { await rm(lock, { recursive: true, force: true }); continue; } } catch { continue; }
      if (Date.now() > deadline) throw new Error('workspace registry lock timeout');
      await sleep(10 + Math.random() * 20);
    }
  }
  try { return await fn(); } finally { await rm(lock, { recursive: true, force: true }).catch(() => undefined); }
};

/** Read-modify-write under the lock; the write is temp file + rename so readers never see a partial file. */
const mutate = async (env: NodeJS.ProcessEnv, change: (current: RegisteredWorkspace[]) => RegisteredWorkspace[]): Promise<void> => {
  const dir = registryDir(env);
  await mkdir(dir, { recursive: true });
  await withLock(dir, async () => {
    let current: RegisteredWorkspace[] = [];
    try { current = parse(await readFile(registryPath(env), 'utf8')); } catch { /* first write */ }
    const file: RegistryFile = { version: 1, workspaces: change(current) };
    const tmp = join(dir, `workspaces.json.${process.pid}.${Date.now()}.tmp`);
    await writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`);
    await rename(tmp, registryPath(env));
  });
};

const real = (path: string): string => { try { return realpathSync(path); } catch { return resolve(path); } };

/** True when `path` lives under the OS temp dir; symlinks resolved so macOS `/var` and `/private/var` compare equal. */
export const isUnderTempDir = (path: string): boolean => {
  const base = real(tmpdir());
  const target = real(path);
  return target === base || target.startsWith(base.endsWith(sep) ? base : base + sep);
};

/** A linked task worktree shares the primary checkout's `.tasks/`; register that primary root, not the worktree. */
const primaryRoot = async (path: string): Promise<string> => {
  const commonDir = await gitCommonDir(path);
  if (commonDir === null) return path;
  const main = mainWorktreeRoot(commonDir);
  if (real(main) === real(path)) return path;
  try { await access(join(main, '.tasks')); return main; } catch { return path; }
};

/**
 * Record that `root` was just resolved. Never throws; returns whether the registry was updated.
 * Temp-dir roots are skipped unless `TK_STATE_DIR` is set explicitly (scratch workspaces from tests/demos).
 */
export const recordWorkspace = async (root: string, env: NodeJS.ProcessEnv = process.env, now: Date = new Date()): Promise<boolean> => {
  try {
    const path = await primaryRoot(resolve(root));
    if (!env['TK_STATE_DIR'] && isUnderTempDir(path)) return false;
    const entry: RegisteredWorkspace = { key: workspaceKey(path), path, lastSeen: now.toISOString() };
    await mutate(env, (current) => [...current.filter((w) => w.path !== path), entry]);
    return true;
  } catch { return false; }
};

/**
 * The registry entries worth polling (agent-delivery checks run every few seconds, so each must be cheap):
 * those whose `.tasks/` still exists, minus scratch workspaces under the OS temp dir unless `TK_STATE_DIR`
 * is set explicitly (the same rule `recordWorkspace` applies). Read-only: nothing is pruned from the file.
 */
export const pollableWorkspaces = async (env: NodeJS.ProcessEnv = process.env): Promise<readonly RegisteredWorkspace[]> => {
  const keep: RegisteredWorkspace[] = [];
  for (const w of await listWorkspaces(env)) {
    if (!env['TK_STATE_DIR'] && isUnderTempDir(w.path)) continue;
    try { await access(join(w.path, '.tasks')); } catch { continue; }
    keep.push(w);
  }
  return keep;
};

/** Drop entries whose folder no longer has `.tasks/`. Returns the removed entries. */
export const pruneWorkspaces = async (env: NodeJS.ProcessEnv = process.env): Promise<readonly RegisteredWorkspace[]> => {
  const removed: RegisteredWorkspace[] = [];
  const dead = new Set<string>();
  for (const w of await listWorkspaces(env)) {
    try { await access(join(w.path, '.tasks')); } catch { dead.add(w.path); }
  }
  if (dead.size === 0) return removed;
  await mutate(env, (current) => current.filter((w) => { if (dead.has(w.path)) { removed.push(w); return false; } return true; }));
  return removed;
};
