/**
 * Branch sync (`tk sync`): how a task branch stands against its base branch
 * and bringing it up to date by rebasing it onto the base tip inside its own
 * worktree. Never touches the base branch.
 *
 * `gitBranchStanding` is read-only and never touches a working tree: counts come
 * from `rev-list`, conflict prediction from `git merge-tree --write-tree`
 * (a trial three-way merge that only writes objects). It predicts a merge, which
 * can differ from the commit-by-commit rebase in rare cases; the rebase itself
 * is the authority. A conflicting rebase is left in progress in the worktree
 * (resumable with `gitRebaseContinue` / `gitRebaseAbort`). Nothing here throws.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bunRunner, type ProcessRunner } from "./runner.js";
import { gitBranchHead, gitHasUncommittedChanges } from "./commands.js";

export interface BranchStanding {
  /** Commits on the branch not on the base. */
  readonly ahead: number;
  /** Commits on the base not on the branch. */
  readonly behind: number;
  /** Current base tip. */
  readonly baseTip: string;
  /** True when an update would conflict; false when clean or not behind. */
  readonly conflicts: boolean;
  /** Conflicted paths predicted by the trial merge. */
  readonly conflictFiles: readonly string[];
}

const lines = (text: string): string[] => text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
const firstLine = (text: string): string => lines(text)[0] ?? "unknown error";

/** Ahead/behind and predicted conflict of `branch` against `baseBranch`; null when either ref is unresolvable. */
export const gitBranchStanding = async (cwd: string, baseBranch: string, branch: string, runner: ProcessRunner = bunRunner): Promise<BranchStanding | null> => {
  const baseTip = await gitBranchHead(cwd, `refs/heads/${baseBranch}`, runner);
  const head = await gitBranchHead(cwd, `refs/heads/${branch}`, runner);
  if (baseTip === null || head === null) return null;
  const counts = await runner.run(["git", "rev-list", "--left-right", "--count", `refs/heads/${baseBranch}...refs/heads/${branch}`], cwd);
  if (counts.code !== 0) return null;
  const [behind, ahead] = counts.stdout.split(/\s+/).map((part) => Number.parseInt(part, 10));
  if (behind === undefined || ahead === undefined || Number.isNaN(behind) || Number.isNaN(ahead)) return null;
  if (behind === 0) return { ahead, behind, baseTip, conflicts: false, conflictFiles: [] };
  const trial = await runner.run(["git", "merge-tree", "--write-tree", "--name-only", "--no-messages", `refs/heads/${baseBranch}`, `refs/heads/${branch}`], cwd);
  if (trial.code === 0) return { ahead, behind, baseTip, conflicts: false, conflictFiles: [] };
  // Exit 1 = conflicts (line 1 is the tree, then the conflicted names); anything else = could not tell.
  if (trial.code !== 1) return { ahead, behind, baseTip, conflicts: false, conflictFiles: [] };
  return { ahead, behind, baseTip, conflicts: true, conflictFiles: [...new Set(lines(trial.stdout).slice(1))] };
};

/** True while a rebase is in progress in the worktree at `cwd`. */
export const gitRebaseInProgress = async (cwd: string, runner: ProcessRunner = bunRunner): Promise<boolean> => {
  for (const name of ["rebase-merge", "rebase-apply"]) {
    const found = await runner.run(["git", "rev-parse", "--path-format=absolute", "--git-path", name], cwd);
    if (found.code === 0 && found.stdout !== "" && existsSync(found.stdout)) return true;
  }
  return false;
};

export interface RebaseSuccess {
  readonly ok: true;
  /** Branch tip after the update. */
  readonly head: string;
  /** Base tip the branch now sits on (merge base of base and branch). */
  readonly base: string;
}
export interface RebaseFailure {
  readonly ok: false;
  readonly kind: "refused" | "conflict";
  readonly reason: string;
  /** Conflicted paths (kind `conflict`); the rebase is then still in progress. */
  readonly files: readonly string[];
  /** Conflict hunks per conflicted file (`<<<<<<<` ... `>>>>>>>` blocks in the worktree copy); kind `conflict`. */
  readonly hunks?: Readonly<Record<string, number>>;
}
export type RebaseOutcome = RebaseSuccess | RebaseFailure;

const refuse = (reason: string): RebaseFailure => ({ ok: false, kind: "refused", reason, files: [] });

/**
 * Conflict hunks in a file's text: `<<<<<<<` opens, a lone `=======` splits, `>>>>>>>` closes; an unclosed
 * block counts as one. A `=======` outside a block (a markdown heading underline) is not a marker.
 */
export const countConflictHunks = (content: string): number => {
  let hunks = 0;
  let open = false;
  for (const line of content.split(/\r?\n/)) {
    if (/^<{7}(?: |$)/.test(line)) { if (open) hunks += 1; open = true; }
    else if (open && /^>{7}(?: |$)/.test(line)) { hunks += 1; open = false; }
  }
  return open ? hunks + 1 : hunks;
};

/** Hunk counts for the files that still hold markers in the worktree (files with none are left out). */
const hunkCounts = (worktree: string, files: readonly string[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const file of files) {
    try {
      const count = countConflictHunks(readFileSync(join(worktree, file), "utf8"));
      if (count > 0) out[file] = count;
    } catch { /* deleted or unreadable: no markers to count */ }
  }
  return out;
};

/** The file where the paths the rebase last stopped on are remembered (one stop at a time: each stop is resolved on its own) ; it lives in the worktree's git dir, so is never tracked. */
const recordPath = async (worktree: string, runner: ProcessRunner): Promise<string | null> => {
  const found = await runner.run(["git", "rev-parse", "--path-format=absolute", "--git-path", "tk-sync-conflicts"], worktree);
  return found.code === 0 && found.stdout !== "" ? found.stdout : null;
};
const remember = async (worktree: string, files: readonly string[], runner: ProcessRunner): Promise<void> => {
  const path = await recordPath(worktree, runner);
  if (path === null) return;
  try { writeFileSync(path, files.join("\n")); } catch { /* best effort: the live unmerged list still guards */ }
};
const recalled = (path: string): string[] => { try { return lines(readFileSync(path, "utf8")); } catch { return []; } };
const forget = async (worktree: string, runner: ProcessRunner): Promise<void> => {
  const path = await recordPath(worktree, runner);
  if (path !== null) rmSync(path, { force: true });
};

const conflictOutcome = async (worktree: string, reason: string, runner: ProcessRunner): Promise<RebaseFailure> => {
  const files = await conflictedFiles(worktree, runner);
  await remember(worktree, files, runner);
  return { ok: false, kind: "conflict", reason, files, hunks: hunkCounts(worktree, files) };
};

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Why \`--continue\` must not go on: a file the rebase listed as conflicted (remembered at the stop, plus
 * what is unmerged now) still holds conflict markers, or has unstaged changes. Null when it is fine.
 */
const unresolvedReason = async (worktree: string, runner: ProcessRunner): Promise<string | null> => {
  const path = await recordPath(worktree, runner);
  const files = [...new Set([...(path === null ? [] : recalled(path)), ...(await conflictedFiles(worktree, runner))])];
  if (files.length === 0) return null;
  const hunks = hunkCounts(worktree, files);
  const marked = Object.entries(hunks);
  const unstaged: string[] = [];
  for (const file of files) {
    if (file in hunks) continue;
    if (lines((await runner.run(["git", "diff", "--name-only", "--", file], worktree)).stdout).length > 0) unstaged.push(file);
  }
  const parts = [
    ...(marked.length > 0 ? [`conflict markers remain in ${marked.map(([file, n]) => `${file} (${plural(n, "hunk")})`).join(", ")}`] : []),
    ...(unstaged.length > 0 ? [`unstaged changes in ${unstaged.join(", ")}`] : []),
  ];
  return parts.length === 0 ? null : `${parts.join("; ")}; edit them, \`git add\` them, then continue`;
};

const conflictedFiles = async (cwd: string, runner: ProcessRunner): Promise<string[]> =>
  lines((await runner.run(["git", "diff", "--name-only", "--diff-filter=U"], cwd)).stdout);

const finished = async (cwd: string, baseBranch: string, runner: ProcessRunner): Promise<RebaseOutcome> => {
  const head = await gitBranchHead(cwd, "HEAD", runner);
  const merged = await runner.run(["git", "merge-base", `refs/heads/${baseBranch}`, "HEAD"], cwd);
  if (head === null || merged.code !== 0) return refuse("could not resolve the branch after the rebase");
  return { ok: true, head, base: merged.stdout };
};

/** Rebases the branch checked out at `worktree` onto `baseBranch`; a conflict leaves the rebase in progress. */
export const gitRebaseOntoBase = async (worktree: string, baseBranch: string, runner: ProcessRunner = bunRunner): Promise<RebaseOutcome> => {
  if (await gitRebaseInProgress(worktree, runner)) return refuse("a sync rebase is already in progress; resolve it, then continue or abort");
  if (await gitHasUncommittedChanges(worktree, runner)) return refuse(`worktree ${worktree} has uncommitted changes; commit or discard them first`);
  const rebased = await runner.run(["git", "-c", "core.editor=true", "rebase", baseBranch], worktree);
  if (rebased.code === 0) return finished(worktree, baseBranch, runner);
  if (await gitRebaseInProgress(worktree, runner)) { await forget(worktree, runner); return conflictOutcome(worktree, `rebase onto ${baseBranch} conflicts`, runner); }
  return refuse(`rebase failed: ${firstLine(rebased.stderr || rebased.stdout)}`);
};

/** Finishes a rebase left in progress, once its conflicts are resolved and staged. */
export const gitRebaseContinue = async (worktree: string, baseBranch: string, runner: ProcessRunner = bunRunner): Promise<RebaseOutcome> => {
  if (!(await gitRebaseInProgress(worktree, runner))) return refuse("no sync rebase is in progress");
  const unresolved = await unresolvedReason(worktree, runner);
  if (unresolved !== null) return refuse(unresolved);
  const next = await runner.run(["git", "-c", "core.editor=true", "rebase", "--continue"], worktree);
  if (next.code === 0) { await forget(worktree, runner); return finished(worktree, baseBranch, runner); }
  const files = await conflictedFiles(worktree, runner);
  if (await gitRebaseInProgress(worktree, runner)) {
    return files.length > 0
      ? conflictOutcome(worktree, "the rebase still has conflicts", runner)
      : refuse(`rebase --continue failed: ${firstLine(next.stderr || next.stdout)}; resolve and \`git add\` the files, then continue`);
  }
  return refuse(`rebase --continue failed: ${firstLine(next.stderr || next.stdout)}`);
};

/** Abandons a rebase left in progress; the branch returns to where it was. */
export const gitRebaseAbort = async (worktree: string, runner: ProcessRunner = bunRunner): Promise<{ readonly ok: boolean; readonly reason: string }> => {
  if (!(await gitRebaseInProgress(worktree, runner))) return { ok: false, reason: "no sync rebase is in progress" };
  await forget(worktree, runner);
  const aborted = await runner.run(["git", "rebase", "--abort"], worktree);
  return aborted.code === 0 ? { ok: true, reason: "" } : { ok: false, reason: firstLine(aborted.stderr || aborted.stdout) };
};
