/**
 * Landing: the one operation that puts an approved task's branch
 * onto its base branch, local only. Policy lives here, git mechanics in
 * `@tasks/git`'s `gitLandBranch`.
 *
 *   - refuses unless the task is `approved`;
 *   - strategy: `--strategy` > `merge.strategy` in `.tasks/config.json` > `rebase`;
 *   - records `metadata.landed = {strategy, baseBranch, commit, branchHead,
 *     baseBefore, at}` — the proof `tk close`'s prune accepts after a squash
 *     (the branch is then not an ancestor of the base) — and, after a rebase,
 *     re-pins `metadata.changeset.base` to the base tip the work was rebased
 *     onto, so the frozen changeset is exactly base-at-landing..landed-tip and
 *     never swallows unrelated base commits;
 *   - idempotent: an already-landed task returns its record untouched.
 *
 * Failures (wrong status, dirty tree, conflict, moved base) throw a
 * `MessageError`; a throw inside `store.transact` rolls the whole unit back, so
 * a refused `tk close` leaves the task `approved`.
 */
import type { Issue, JsonValue } from '@tasks/domain';
import type { IssueUnitOfWork } from '@tasks/application';
import {
  bunRunner, DEFAULT_MERGE_STRATEGY, gitBranchExists, gitCommonDir, gitDefaultBranch, gitIsMergedToBase, gitLandBranch, isMergeStrategy, mainWorktreeRoot,
  type LandedRecord, type MergeStrategy, type ProcessRunner,
} from '@tasks/git';
import { readWorkspaceConfig } from '@tasks/workspace';
import { MessageError } from '../errors.js';
import { getOrThrow } from '../store.js';

export interface LandCtx { readonly root: string; readonly tasksDir: string }

export interface LandingRecord {
  readonly [key: string]: JsonValue;
  readonly strategy: MergeStrategy;
  readonly baseBranch: string;
  readonly commit: string;
  readonly branchHead: string;
  readonly baseBefore: string;
  readonly at: string;
}

export interface LandResult {
  readonly issue: Issue;
  readonly landing: LandingRecord;
  /** True when the task had already been landed; nothing moved. */
  readonly already: boolean;
}

const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown): string | null => typeof value === 'string' && value !== '' ? value : null;

/** The landing `tk close` recorded on the task, or null. */
export const readLanding = (issue: Issue): LandingRecord | null => {
  const raw = record(issue.metadata['landed']);
  if (raw === null) return null;
  const strategy = raw['strategy'];
  const baseBranch = text(raw['baseBranch']);
  const commit = text(raw['commit']);
  const branchHead = text(raw['branchHead']);
  const baseBefore = text(raw['baseBefore']);
  const at = text(raw['at']);
  if (!isMergeStrategy(strategy) || baseBranch === null || commit === null || branchHead === null || baseBefore === null || at === null) return null;
  return { strategy, baseBranch, commit, branchHead, baseBefore, at };
};

/** `LandedRecord` shape `@tasks/git`'s prune accepts as proof of merge. */
export const landedProof = (issue: Issue): LandedRecord | undefined => {
  const landing = readLanding(issue);
  return landing === null ? undefined : { commit: landing.commit, branchHead: landing.branchHead, baseBranch: landing.baseBranch };
};

export interface MergeSettings { readonly strategy: MergeStrategy; readonly onClose: boolean }

/** `merge.strategy` / `merge.onClose` from `.tasks/config.json`, defaults applied. */
export const readMergeSettings = async (tasksDir: string): Promise<MergeSettings> => {
  const config = await readWorkspaceConfig(tasksDir).catch(() => null);
  return { strategy: config?.merge?.strategy ?? DEFAULT_MERGE_STRATEGY, onClose: config?.merge?.onClose ?? true };
};

export const mainRootOf = async (root: string, runner: ProcessRunner): Promise<string> => {
  const commonDir = await gitCommonDir(root, runner);
  return commonDir === null ? root : mainWorktreeRoot(commonDir);
};

/** Local base branch: the one `tk work` recorded, else the repo's default branch (remote prefix stripped to the local branch). */
export const baseBranchOf = async (mainRoot: string, issue: Issue, runner: ProcessRunner): Promise<string | null> => {
  const recorded = text(record(issue.metadata['changeset'])?.['baseBranch']);
  if (recorded !== null) return recorded;
  const fallback = await gitDefaultBranch(mainRoot, runner);
  if (fallback === null) return null;
  const local = fallback.replace(/^origin\//, '');
  return await gitBranchExists(mainRoot, local, runner) ? local : fallback;
};

/** Lands one approved task; see the module doc. Throws `MessageError` on any refusal. */
export const landIssueUow = async (
  uow: IssueUnitOfWork,
  ctx: LandCtx,
  id: string,
  opts: { readonly strategy?: MergeStrategy; readonly runner?: ProcessRunner } = {},
): Promise<LandResult> => {
  const runner = opts.runner ?? bunRunner;
  const issue = await getOrThrow(uow, id);
  if (issue.status !== 'approved') throw new MessageError(`landing needs an approved task; ${issue.id} is ${issue.status}`);
  const existing = readLanding(issue);
  if (existing !== null) return { issue, landing: existing, already: true };
  if (issue.branch === null || issue.branch === '') throw new MessageError(`${issue.id} has no branch to land; run \`tk work ${issue.id}\` first`);
  const strategy = opts.strategy ?? (await readMergeSettings(ctx.tasksDir)).strategy;
  const mainRoot = await mainRootOf(ctx.root, runner);
  const baseBranch = await baseBranchOf(mainRoot, issue, runner);
  if (baseBranch === null) throw new MessageError(`cannot land ${issue.id}: no base branch recorded and no default branch found`);
  const outcome = await gitLandBranch(mainRoot, {
    branch: issue.branch,
    baseBranch,
    worktree: text(issue.metadata['worktree']),
    strategy,
    message: `${issue.title} (${issue.id})`,
  }, runner);
  if (!outcome.ok) {
    throw new MessageError(outcome.kind === 'conflict'
      ? `merge conflict landing ${issue.id} onto ${baseBranch} (${strategy}); nothing was changed. Conflicted files: ${outcome.files.join(', ') || '(unknown)'}. Run \`tk sync ${issue.id}\` to rebase the branch onto ${baseBranch} and resolve the conflicts in the task worktree, then close again`
      : `cannot land ${issue.id}: ${outcome.reason}`);
  }
  const landing: LandingRecord = { strategy, baseBranch, commit: outcome.landed, branchHead: outcome.branchHead, baseBefore: outcome.baseBefore, at: new Date().toISOString() };
  const changeset = record(issue.metadata['changeset']);
  // Rebase rewrote the branch onto baseBefore: re-pin so the changeset is baseBefore..landed tip.
  const repinned = strategy === 'rebase' && changeset !== null && text(changeset['head']) === null
    ? { ...changeset, base: outcome.baseBefore, baseBranch } as Record<string, JsonValue>
    : changeset as Record<string, JsonValue> | null;
  const next: Issue = { ...issue, metadata: { ...issue.metadata, landed: landing, ...(repinned !== null ? { changeset: repinned } : {}) }, updatedAt: new Date() };
  const saved = await uow.save(next);
  if (!saved.ok) throw new MessageError('save failed');
  return { issue: next, landing, already: false };
};

/**
 * Close-time landing: only an `approved` task with a live branch that is not
 * already merged by hand, and only when `merge.onClose` is on and the caller did
 * not pass `--no-merge`. Returns null when nothing needed landing; throws (and
 * so refuses the close) when landing fails.
 */
export const landOnClose = async (
  uow: IssueUnitOfWork,
  ctx: LandCtx,
  issue: Issue,
  opts: { readonly noMerge?: boolean; readonly strategy?: MergeStrategy; readonly runner?: ProcessRunner } = {},
): Promise<LandResult | null> => {
  if (issue.status !== 'approved' || opts.noMerge === true) return null;
  if (issue.branch === null || issue.branch === '' || readLanding(issue) !== null || issue.metadata['landedOutside'] !== undefined) return null;
  if (!(await readMergeSettings(ctx.tasksDir)).onClose) return null;
  const runner = opts.runner ?? bunRunner;
  const mainRoot = await mainRootOf(ctx.root, runner);
  if (!(await gitBranchExists(mainRoot, issue.branch, runner))) return null;
  const base = text(record(issue.metadata['changeset'])?.['base']);
  if (base !== null && await gitIsMergedToBase(mainRoot, base, issue.branch, runner)) return null;
  return landIssueUow(uow, ctx, issue.id, { ...(opts.strategy !== undefined ? { strategy: opts.strategy } : {}), ...(runner === bunRunner ? {} : { runner }) });
};

/**
 * Close guard for a task that is NOT approved: closing it would orphan branch
 * commits that never reached the base. Throws a `MessageError` (refusing the
 * close) when the task's branch exists with commits not on its base, unless
 * `force`. No branch, no recorded base, or a merged branch: no refusal.
 */
export const refuseUnlandedClose = async (
  ctx: LandCtx,
  issue: Issue,
  opts: { readonly force?: boolean; readonly runner?: ProcessRunner } = {},
): Promise<void> => {
  if (issue.status === 'approved' || issue.status === 'closed' || opts.force === true) return;
  if (issue.branch === null || issue.branch === '') return;
  const base = text(record(issue.metadata['changeset'])?.['base']);
  if (base === null) return;
  const runner = opts.runner ?? bunRunner;
  const mainRoot = await mainRootOf(ctx.root, runner);
  if (!(await gitBranchExists(mainRoot, issue.branch, runner))) return;
  if (await gitIsMergedToBase(mainRoot, base, issue.branch, runner)) return;
  throw new MessageError(`cannot close ${issue.id}: branch ${issue.branch} has commits not on its base and the task is ${issue.status}, not approved; get it approved (tk close then lands it) or pass --force to close anyway`);
};
