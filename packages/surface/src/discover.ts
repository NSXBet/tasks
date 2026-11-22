import { realpathSync } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { searchPath } from '@tasks/beads';
import { gitCommonDir, gitToplevel, mainWorktreeRoot } from '@tasks/git';

/**
 * Workspace discovery, moved from the CLI (rootFrom): only `.tasks/` is a
 * tasks workspace; a `.beads/` directory is a migration source, not a root.
 * The upward walk stops at the first enclosing `.git`, which is exactly where
 * a linked worktree's own tree ends — it has no `.tasks/` of its own by
 * design. Fall back to the main worktree sharing this repo's `.git`, the same
 * discovery `git worktree` itself uses.
 *
 * Rule: a linked git worktree of a repo whose primary checkout has `.tasks/`
 * resolves to the primary root, even though the worktree checks out the tracked
 * `.tasks/config.json` (so it has a `.tasks/` of its own, with no database).
 * Every surface then acts on the shared task store. A `.tasks/` inside a
 * subdirectory of a worktree, or a repo that is not a linked worktree, is left
 * alone; `-C <path>` and `--root` still name the primary or a worktree freely.
 */
export const rootFrom = async (from: string): Promise<string | null> => {
  // A missing start directory can't be a workspace, and a git spawn with it as
  // cwd fails posix_spawn ENOENT before git can report anything.
  try { await stat(from); } catch { return null; }
  for (const path of await searchPath(from)) {
    try { await access(join(path, '.tasks')); } catch { continue; }
    return await primaryOf(path);
  }
  const commonDir = await gitCommonDir(from);
  if (commonDir === null) return null;
  const mainRoot = mainWorktreeRoot(commonDir);
  try { await access(join(mainRoot, '.tasks')); return mainRoot; } catch { return null; }
};

const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };

/** `path` (a dir holding `.tasks/`) unless it is the top of a linked worktree whose primary checkout has `.tasks/`. */
const primaryOf = async (path: string): Promise<string> => {
  const commonDir = await gitCommonDir(path);
  if (commonDir === null) return path;
  const main = mainWorktreeRoot(commonDir);
  if (real(main) === real(path)) return path;
  const top = await gitToplevel(path);
  if (top === null || real(top) !== real(path)) return path;
  try { await access(join(main, '.tasks')); return main; } catch { return path; }
};
