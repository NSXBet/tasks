/**
 * Sync (`tk sync <id>`): report how a task branch stands against its recorded
 * base branch, and bring it up to date by rebasing it onto the base tip inside
 * the task worktree. Policy here, git mechanics in `@tasks/git`'s `rebase.ts`.
 *
 *   - `syncReport` is read-only (no working tree is touched): ahead/behind,
 *     predicted conflict, whether a sync rebase is in progress;
 *   - `syncIssueUow` rebases and re-pins `metadata.changeset.base` to the base
 *     tip the branch now sits on, so the changeset shows only the task's work;
 *     a conflict leaves the rebase in progress (`continue` / `abort` resume it);
 *   - `refuseSyncInProgress` is the guard `tk close` / `tk finish` use so a
 *     half-finished rebase is never closed over or handed off.
 *
 * The base branch is never modified. A frozen (closed) changeset is never
 * re-pinned, and a closed task is not synced.
 */
import type { Issue, JsonValue } from '@tasks/domain';
import type { IssueUnitOfWork } from '@tasks/application';
import {
  bunRunner, gitBranchExists, gitBranchStanding, gitRebaseAbort, gitRebaseContinue, gitRebaseInProgress, gitRebaseOntoBase, gitWorktreeList,
  type ProcessRunner, type RebaseOutcome,
} from '@tasks/git';
import { MessageError } from '../errors.js';
import { getOrThrow } from '../store.js';
import { baseBranchOf, mainRootOf, type LandCtx } from './merge.js';

const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown): string | null => typeof value === 'string' && value !== '' ? value : null;

export interface SyncReport {
  readonly id: string;
  readonly branch: string;
  readonly baseBranch: string;
  /** `metadata.changeset.base` as pinned now. */
  readonly pinnedBase: string | null;
  readonly baseTip: string;
  readonly ahead: number;
  readonly behind: number;
  /** Predicted: an update would conflict. */
  readonly conflicts: boolean;
  readonly conflictFiles: readonly string[];
  /** The task worktree, or null when it is gone (`tk work <id>` recreates it). */
  readonly worktree: string | null;
  /** A sync rebase is in progress in the worktree. */
  readonly inProgress: boolean;
}

/** The task's worktree: by branch, else by the recorded path (a worktree mid-rebase has a detached HEAD, so no branch). */
const findWorktree = async (mainRoot: string, issue: Issue, runner: ProcessRunner): Promise<string | null> => {
  const entries = await gitWorktreeList(mainRoot, runner);
  const recorded = text(issue.metadata['worktree']);
  const entry = entries.find((candidate) => candidate.branch === issue.branch) ?? (recorded === null ? undefined : entries.find((candidate) => candidate.path === recorded));
  return entry?.path ?? null;
};

/** Everything the report needs about where the task lives; null `reason` means ok. */
const locate = async (ctx: LandCtx, issue: Issue, runner: ProcessRunner) => {
  if (issue.branch === null || issue.branch === '') return { reason: `${issue.id} has no branch; run \`tk work ${issue.id}\` first` } as const;
  const mainRoot = await mainRootOf(ctx.root, runner);
  if (!(await gitBranchExists(mainRoot, issue.branch, runner))) return { reason: `branch ${issue.branch} no longer exists; run \`tk work ${issue.id}\` to recreate it` } as const;
  const baseBranch = await baseBranchOf(mainRoot, issue, runner);
  if (baseBranch === null) return { reason: `no base branch recorded for ${issue.id} and no default branch found` } as const;
  if (!(await gitBranchExists(mainRoot, baseBranch, runner))) return { reason: `base branch ${baseBranch} does not exist` } as const;
  return { reason: null, mainRoot, baseBranch, branch: issue.branch, worktree: await findWorktree(mainRoot, issue, runner) } as const;
};

/** Read-only standing of a task branch against its base. Throws `MessageError` when there is nothing to compare. */
export const syncReport = async (ctx: LandCtx, issue: Issue, runner: ProcessRunner = bunRunner): Promise<SyncReport> => {
  const where = await locate(ctx, issue, runner);
  if (where.reason !== null) throw new MessageError(where.reason);
  const standing = await gitBranchStanding(where.mainRoot, where.baseBranch, where.branch, runner);
  if (standing === null) throw new MessageError(`could not compare ${where.branch} with ${where.baseBranch}`);
  const inProgress = where.worktree !== null && await gitRebaseInProgress(where.worktree, runner);
  return {
    id: issue.id, branch: where.branch, baseBranch: where.baseBranch, pinnedBase: text(record(issue.metadata['changeset'])?.['base']),
    baseTip: standing.baseTip, ahead: standing.ahead, behind: standing.behind, conflicts: standing.conflicts, conflictFiles: standing.conflictFiles,
    worktree: where.worktree, inProgress,
  };
};

/** How many commits the branch is behind its base; null when unknown (no branch, base, or git failure). Never throws. */
export const branchBehind = async (ctx: LandCtx, issue: Issue, runner: ProcessRunner = bunRunner): Promise<{ readonly behind: number; readonly baseBranch: string } | null> => {
  if (issue.status === 'closed') return null;
  try {
    const report = await syncReport(ctx, issue, runner);
    return { behind: report.behind, baseBranch: report.baseBranch };
  } catch {
    return null;
  }
};

/** Refuses (`MessageError`) while a sync rebase is in progress in the task's worktree. */
export const refuseSyncInProgress = async (ctx: LandCtx, issue: Issue, verb: string, runner: ProcessRunner = bunRunner): Promise<void> => {
  if (issue.branch === null || issue.branch === '') return;
  const mainRoot = await mainRootOf(ctx.root, runner);
  const worktree = await findWorktree(mainRoot, issue, runner);
  if (worktree === null || !(await gitRebaseInProgress(worktree, runner))) return;
  throw new MessageError(`cannot ${verb} ${issue.id}: a \`tk sync\` rebase is in progress in ${worktree}; resolve the conflicts and run \`tk sync ${issue.id} --continue\`, or \`tk sync ${issue.id} --abort\``);
};

export type SyncMode = 'update' | 'continue' | 'abort';

export interface SyncResult {
  readonly issue: Issue;
  readonly mode: SyncMode;
  readonly baseBranch: string;
  /** `done`: branch is on the base tip; `conflict`: rebase left in progress; `aborted`; `current`: already up to date. */
  readonly state: 'done' | 'conflict' | 'aborted' | 'current';
  readonly worktree: string;
  readonly behindBefore: number;
  readonly conflictFiles: readonly string[];
  /** Conflict hunks per conflicted file (state `conflict`). */
  readonly conflictHunks: Readonly<Record<string, number>>;
  /** The base `changeset.base` was re-pinned to (state `done`/`current`). */
  readonly base: string | null;
}

/**
 * Updates the task branch onto its base tip (`update`), finishes a conflicted
 * rebase (`continue`), or abandons it (`abort`). A conflict is a *result*
 * (state `conflict`), not an error, so the in-progress rebase survives the call;
 * every refusal throws `MessageError`. Re-pins the changeset base on success.
 */
export const syncIssueUow = async (
  uow: IssueUnitOfWork,
  ctx: LandCtx,
  id: string,
  mode: SyncMode,
  runner: ProcessRunner = bunRunner,
): Promise<SyncResult> => {
  const issue = await getOrThrow(uow, id);
  if (issue.status === 'closed') throw new MessageError(`${issue.id} is closed; nothing to sync`);
  const where = await locate(ctx, issue, runner);
  if (where.reason !== null) throw new MessageError(where.reason);
  if (where.worktree === null) throw new MessageError(`the worktree for ${issue.id} is gone; run \`tk work ${issue.id}\` to recreate it, then sync`);
  const worktree = where.worktree;
  const standing = await gitBranchStanding(where.mainRoot, where.baseBranch, where.branch, runner);
  const behindBefore = standing?.behind ?? 0;
  const base = { issue, mode, baseBranch: where.baseBranch, worktree, behindBefore } as const;

  if (mode === 'abort') {
    const aborted = await gitRebaseAbort(worktree, runner);
    if (!aborted.ok) throw new MessageError(`cannot abort sync of ${issue.id}: ${aborted.reason}`);
    return { ...base, state: 'aborted', conflictFiles: [], conflictHunks: {}, base: null };
  }
  const outcome: RebaseOutcome = mode === 'continue'
    ? await gitRebaseContinue(worktree, where.baseBranch, runner)
    : await gitRebaseOntoBase(worktree, where.baseBranch, runner);
  if (!outcome.ok) {
    if (outcome.kind === 'conflict') return { ...base, state: 'conflict', conflictFiles: outcome.files, conflictHunks: outcome.hunks ?? {}, base: null };
    throw new MessageError(`cannot sync ${issue.id}: ${outcome.reason}`);
  }
  const changeset = record(issue.metadata['changeset']);
  // Nothing to rebase and the pin already matches: nothing changed. (A pin that is stale after a hand-run
  // `git rebase --continue` falls through and is re-pinned below.)
  if (mode === 'update' && behindBefore === 0 && text(changeset?.['base']) === outcome.base) return { ...base, state: 'current', conflictFiles: [], conflictHunks: {}, base: outcome.base };
  // A frozen changeset (head recorded) is a closed task's snapshot; never re-pin it.
  const repin = changeset !== null && text(changeset['head']) === null;
  const next: Issue = repin
    ? { ...issue, metadata: { ...issue.metadata, changeset: { ...changeset, base: outcome.base, baseBranch: where.baseBranch } as Record<string, JsonValue> }, updatedAt: new Date() }
    : issue;
  if (repin) {
    const saved = await uow.save(next);
    if (!saved.ok) throw new MessageError('save failed');
  }
  return { ...base, issue: next, state: 'done', conflictFiles: [], conflictHunks: {}, base: outcome.base };
};
