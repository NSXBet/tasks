import { listWorkspaces, type RegisteredWorkspace } from './registry.js';

/**
 * Qualified task ids: `<key>:<id>` names a task in any registered workspace
 * (key from the machine-level registry, see `workspaceKey`). Plain ids stay
 * workspace-relative. Task ids never contain `:`, so the first colon splits.
 */
export type QualifiedId = { readonly key: string; readonly id: string };

const KEY_SHAPE = /^[A-Za-z0-9._-]+$/;
/** A full registry key: `<folder>-<6 hex>`. Anything shaped like this that is unknown is an error, not a plain id. */
const FULL_KEY_SHAPE = /^[A-Za-z0-9._-]+-[0-9a-f]{6}$/;
const ID_SHAPE = /^[^\s:/?#]+$/;

export class QualifiedIdError extends Error {
  constructor(message: string) { super(message); this.name = 'QualifiedIdError'; }
}

/** `key:id` -> parts, or null when `text` is not shaped like a qualified id (a plain id, free text, a URL). */
export const parseQualifiedId = (text: string): QualifiedId | null => {
  const at = text.indexOf(':');
  if (at <= 0) return null;
  const key = text.slice(0, at);
  const id = text.slice(at + 1);
  return KEY_SHAPE.test(key) && ID_SHAPE.test(id) ? { key, id } : null;
};

export const formatQualifiedId = (key: string, id: string): string => `${key}:${id}`;

const folderOf = (key: string): string => key.replace(/-[0-9a-f]{6}$/, '');

/**
 * Pure resolver: exact key wins; otherwise a unique prefix (`tasks` for
 * `tasks-1a2b3c`, or a hex-start such as `tasks-1a`) is accepted. Several
 * matches are ambiguous (two clones of one folder name) and must be spelled out.
 */
export const matchWorkspaceKey = (key: string, workspaces: readonly RegisteredWorkspace[]): RegisteredWorkspace => {
  const exact = workspaces.find((w) => w.key === key);
  if (exact) return exact;
  const byFolder = workspaces.filter((w) => folderOf(w.key) === key);
  const candidates = byFolder.length > 0 ? byFolder : workspaces.filter((w) => w.key.startsWith(key));
  if (candidates.length === 1) return candidates[0]!;
  if (candidates.length === 0) {
    throw new QualifiedIdError(`unknown workspace key "${key}"; run \`tk workspaces\` to list registered workspaces`);
  }
  throw new QualifiedIdError(`ambiguous workspace key "${key}": matches ${candidates.map((w) => w.key).join(', ')}`);
};

/** Resolve a key (or unique prefix) to its registered workspace. Throws `QualifiedIdError`. */
export const resolveWorkspaceKey = async (key: string, env: NodeJS.ProcessEnv = process.env): Promise<RegisteredWorkspace> =>
  matchWorkspaceKey(key, await listWorkspaces(env));

/**
 * Lenient CLI form: null when `text` is plainly not qualified. A shape that
 * cannot be a plain id with a *full* registry key (`<folder>-<6hex>:<id>`)
 * must resolve (unknown -> error). A bare-prefix qualifier only counts when it
 * matches a registered workspace, so free text like `fix: x` or `a:b` is left alone.
 */
export const tryResolveQualified = async (
  text: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ readonly workspace: RegisteredWorkspace; readonly id: string } | null> => {
  const parsed = parseQualifiedId(text);
  if (parsed === null) return null;
  const workspaces = await listWorkspaces(env);
  if (FULL_KEY_SHAPE.test(parsed.key)) return { workspace: matchWorkspaceKey(parsed.key, workspaces), id: parsed.id };
  try { return { workspace: matchWorkspaceKey(parsed.key, workspaces), id: parsed.id }; } catch (error) {
    // Unknown bare prefix: plain text. Ambiguity is still a real error.
    if (error instanceof QualifiedIdError && error.message.startsWith('ambiguous')) throw error;
    return null;
  }
};
