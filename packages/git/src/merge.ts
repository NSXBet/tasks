/**
 * Landing engine (`tk merge`): land a task branch onto its base branch with
 * one of three strategies, local only (no fetch, no push).
 *
 *   - `rebase`: rebase the branch onto the current base inside the task's own
 *     worktree, then fast-forward the base to the rebased tip;
 *   - `merge`:  a `--no-ff` merge commit;
 *   - `squash`: one commit on the base carrying the task message.
 *
 * Safety contract: every precondition is checked before anything moves; merge
 * and squash are built in a throwaway detached worktree so the user's primary
 * checkout (and its untracked files) is only ever touched by a final
 * `merge --ff-only`, which git refuses atomically; a conflict aborts the rebase
 * or discards the throwaway tree and returns the conflicted files. Nothing here
 * throws — every refusal is a structured outcome.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunRunner, type ProcessRunner } from "./runner.js";
import { gitBranchExists, gitBranchHead, gitHasUncommittedChanges, gitWorktreeList } from "./commands.js";

export const MERGE_STRATEGIES = ["rebase", "merge", "squash"] as const;
export type MergeStrategy = (typeof MERGE_STRATEGIES)[number];
export const DEFAULT_MERGE_STRATEGY: MergeStrategy = "rebase";
export const isMergeStrategy = (value: unknown): value is MergeStrategy => typeof value === "string" && (MERGE_STRATEGIES as readonly string[]).includes(value);

export interface LandInput {
  /** Task branch, e.g. `tk/tasks-abcd`. */
  readonly branch: string;
  /** Local base branch to advance, e.g. `main`. */
  readonly baseBranch: string;
  /** The task's worktree path (required by `rebase`; must be clean when present). */
  readonly worktree: string | null;
  readonly strategy: MergeStrategy;
  /** Commit message for `merge` and `squash`. */
  readonly message: string;
}

export interface LandSuccess {
  readonly ok: true;
  readonly strategy: MergeStrategy;
  readonly baseBranch: string;
  /** Base tip the work was landed onto (rebase target / merge parent). */
  readonly baseBefore: string;
  /** New base tip after landing. */
  readonly landed: string;
  /** Task branch tip at landing (post-rebase for `rebase`). */
  readonly branchHead: string;
}

export interface LandFailure {
  readonly ok: false;
  readonly kind: "refused" | "conflict";
  readonly reason: string;
  /** Conflicted paths (kind `conflict`). */
  readonly files: readonly string[];
}

export type LandOutcome = LandSuccess | LandFailure;

const refuse = (reason: string): LandFailure => ({ ok: false, kind: "refused", reason, files: [] });
const firstLine = (text: string): string => text.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "") ?? "unknown error";

const lines = (text: string): string[] => text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");

/** True when the checkout at `cwd` has uncommitted changes to tracked files (untracked files are ignored). */
export const gitHasTrackedChanges = async (cwd: string, runner: ProcessRunner = bunRunner): Promise<boolean> => {
  const status = await runner.run(["git", "status", "--porcelain", "--untracked-files=no"], cwd);
  return status.code !== 0 || status.stdout !== "";
};

const conflictedFiles = async (cwd: string, runner: ProcessRunner): Promise<string[]> =>
  lines((await runner.run(["git", "diff", "--name-only", "--diff-filter=U"], cwd)).stdout);

const rev = async (cwd: string, ref: string, runner: ProcessRunner): Promise<string | null> => gitBranchHead(cwd, ref, runner);

/**
 * Advances `baseBranch` from `from` to `to` (a descendant). Checked out
 * somewhere: `merge --ff-only` there (git refuses before touching anything if
 * untracked files would be overwritten). Otherwise a compare-and-swap
 * `update-ref`. A moved base fails both ways, never clobbers.
 */
const advanceBase = async (mainRoot: string, baseBranch: string, from: string, to: string, runner: ProcessRunner): Promise<string | null> => {
  const entry = (await gitWorktreeList(mainRoot, runner)).find((candidate) => candidate.branch === baseBranch);
  if (entry !== undefined) {
    const merged = await runner.run(["git", "merge", "--ff-only", to], entry.path);
    return merged.code === 0 ? null : `could not fast-forward ${baseBranch} in ${entry.path}: ${firstLine(merged.stderr || merged.stdout)}`;
  }
  const updated = await runner.run(["git", "update-ref", "-m", `tk merge: ${to}`, `refs/heads/${baseBranch}`, to, from], mainRoot);
  return updated.code === 0 ? null : `${baseBranch} moved while landing; retry (${firstLine(updated.stderr)})`;
};

/** Runs `work` inside a throwaway detached worktree at `baseTip`; always removed afterwards. */
const withTempTree = async <T>(mainRoot: string, baseTip: string, runner: ProcessRunner, work: (path: string) => Promise<T>): Promise<T | LandFailure> => {
  const parent = await mkdtemp(join(tmpdir(), "tk-land-"));
  const path = join(parent, "tree");
  const added = await runner.run(["git", "worktree", "add", "--detach", path, baseTip], mainRoot);
  if (added.code !== 0) {
    await rm(parent, { recursive: true, force: true });
    return refuse(`could not create a temporary worktree: ${firstLine(added.stderr)}`);
  }
  try {
    return await work(path);
  } finally {
    await runner.run(["git", "worktree", "remove", "--force", path], mainRoot);
    await rm(parent, { recursive: true, force: true });
    await runner.run(["git", "worktree", "prune"], mainRoot);
  }
};

export const gitLandBranch = async (mainRoot: string, input: LandInput, runner: ProcessRunner = bunRunner): Promise<LandOutcome> => {
  const { branch, baseBranch, strategy } = input;
  if (!(await gitBranchExists(mainRoot, branch, runner))) return refuse(`branch ${branch} does not exist`);
  if (!(await gitBranchExists(mainRoot, baseBranch, runner))) return refuse(`base branch ${baseBranch} does not exist`);
  const baseBefore = await rev(mainRoot, `refs/heads/${baseBranch}`, runner);
  if (baseBefore === null) return refuse(`could not resolve ${baseBranch}`);

  // Task worktree: must be clean when it exists (rebase also requires it).
  const entries = await gitWorktreeList(mainRoot, runner);
  const taskEntry = entries.find((entry) => entry.branch === branch);
  const taskTree = taskEntry?.path ?? null;
  if (taskTree !== null && await gitHasUncommittedChanges(taskTree, runner)) return refuse(`worktree ${taskTree} has uncommitted changes; commit or discard them first`);
  if (strategy === "rebase" && taskTree === null) return refuse(`rebase needs the task worktree for ${branch}, which is gone; use --strategy merge or squash`);

  // Primary checkout of the base: tracked changes block the final fast-forward.
  const baseEntry = entries.find((entry) => entry.branch === baseBranch);
  if (baseEntry !== undefined && await gitHasTrackedChanges(baseEntry.path, runner))
    return refuse(`${baseBranch} is checked out at ${baseEntry.path} with uncommitted changes to tracked files; commit or stash them first`);

  let result: string;
  let branchHead: string;
  if (strategy === "rebase") {
    const rebased = await runner.run(["git", "rebase", baseBranch], taskTree!);
    if (rebased.code !== 0) {
      const files = await conflictedFiles(taskTree!, runner);
      await runner.run(["git", "rebase", "--abort"], taskTree!);
      return { ok: false, kind: "conflict", reason: `rebase of ${branch} onto ${baseBranch} conflicts`, files };
    }
    const head = await rev(taskTree!, "HEAD", runner);
    if (head === null) return refuse(`could not resolve ${branch} after rebase`);
    result = head;
    branchHead = head;
  } else {
    const before = await rev(mainRoot, `refs/heads/${branch}`, runner);
    if (before === null) return refuse(`could not resolve ${branch}`);
    branchHead = before;
    const built = await withTempTree<string | LandFailure>(mainRoot, baseBefore, runner, async (tree) => {
      const identity = ["-c", "core.editor=true"];
      const merged = strategy === "merge"
        ? await runner.run(["git", ...identity, "merge", "--no-ff", "-m", input.message, branch], tree)
        : await runner.run(["git", ...identity, "merge", "--squash", branch], tree);
      if (merged.code !== 0) {
        const files = await conflictedFiles(tree, runner);
        // The throwaway tree is deleted by the caller; nothing of the attempt survives.
        return { ok: false, kind: "conflict", reason: `${strategy} of ${branch} into ${baseBranch} conflicts`, files } as LandFailure;
      }
      if (strategy === "squash") {
        const staged = await runner.run(["git", "diff", "--cached", "--quiet"], tree);
        if (staged.code === 0) return refuse(`${branch} adds nothing to ${baseBranch}`);
        const committed = await runner.run(["git", "commit", "-m", input.message], tree);
        if (committed.code !== 0) return refuse(`squash commit failed: ${firstLine(committed.stderr || committed.stdout)}`);
      }
      const head = await rev(tree, "HEAD", runner);
      return head ?? refuse("could not resolve the landed commit");
    });
    if (typeof built !== "string") return built;
    result = built;
  }

  if (result === baseBefore) return refuse(`${branch} adds nothing to ${baseBranch}`);
  const advanceError = await advanceBase(mainRoot, baseBranch, baseBefore, result, runner);
  if (advanceError !== null) return refuse(advanceError);
  return { ok: true, strategy, baseBranch, baseBefore, landed: result, branchHead };
};
