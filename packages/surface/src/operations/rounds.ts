/**
 * Landed-branch lifecycle beyond `tk close` (D16, D17).
 *
 * D17 — detection: a `tk/<id>` branch that reached its base by hand (not by
 * `tk close`) is noticed (`recordOutsideLanding`): its commits are on the base,
 * but the task carries no `metadata.landed`. The first notice stores
 * `metadata.landedOutside`, appends a line to the task notes and returns the
 * updated issue; later calls are no-ops, so it is recorded once. `tk close`
 * already skips an already-merged branch, so such a task closes cleanly.
 *
 * D16 — reopen: reopening a task whose branch was landed (by `tk close`, by
 * hand) starts a fresh round (`reopen.mode: fresh`,
 * default). `startFreshRound` moves the landed round (landing, base, frozen
 * changeset) into `metadata.rounds[]`, clears the pins and removes the merged
 * branch/worktree; the next `tk work <id>` then creates `tk/<id>` from the
 * current base tip and pins a new base, so the changeset shows only the new
 * round. `reopen.mode: refuse` declines instead.
 */
import type { Issue, JsonValue } from '@tasks/domain';
import type { IssueUnitOfWork } from '@tasks/application';
import { bunRunner, gitBranchExists, gitBranchHead, gitIsMergedToBase, pruneClosedWorktree, type ProcessRunner } from '@tasks/git';
import { readWorkspaceConfig } from '@tasks/workspace';
import { MessageError } from '../errors.js';
import { baseBranchOf, landedProof, mainRootOf, readLanding, type LandCtx } from './merge.js';

export type ReopenMode = 'fresh' | 'refuse';

const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown): string | null => typeof value === 'string' && value !== '' ? value : null;
const short = (sha: string): string => sha.slice(0, 7);

/** `reopen.mode` from `.tasks/config.json`; `fresh` unless set. */
export const readReopenMode = async (tasksDir: string): Promise<ReopenMode> => (await readWorkspaceConfig(tasksDir).catch(() => null))?.reopen?.mode ?? 'fresh';

export interface OutsideLanding {
  readonly [key: string]: JsonValue;
  /** The merge commit on the base, or the branch tip when history shows none (fast-forward / rebase). */
  readonly commit: string;
  readonly branchHead: string;
  readonly baseBranch: string;
  readonly at: string;
}

/** The out-of-tk landing recorded on the task, or null. */
export const readOutsideLanding = (issue: Issue): OutsideLanding | null => {
  const raw = record(issue.metadata['landedOutside']);
  if (raw === null) return null;
  const commit = text(raw['commit']); const branchHead = text(raw['branchHead']); const baseBranch = text(raw['baseBranch']); const at = text(raw['at']);
  return commit === null || branchHead === null || baseBranch === null || at === null ? null : { commit, branchHead, baseBranch, at };
};

/** One-line warning for a task whose branch landed outside `tk close`; null when none. */
export const outsideLandingWarning = (issue: Issue): string | null => {
  const outside = readOutsideLanding(issue);
  if (outside === null || issue.status === 'closed') return null;
  return `warning: ${issue.id}: branch ${issue.branch ?? ''} was merged into ${outside.baseBranch} outside tk close (at ${short(outside.commit)}); tk close will not land it again. Land through \`tk close\`, never \`git merge\`/\`git rebase\` by hand.`;
};

const git = async (cwd: string, args: readonly string[], runner: ProcessRunner): Promise<string | null> => {
  const result = await runner.run(['git', ...args], cwd);
  return result.code === 0 ? result.stdout.trim() : null;
};

/**
 * Detects a by-hand landing: the branch has commits beyond its pinned base,
 * every one is on the base line, and tk did not land it. Read-only; null when
 * nothing to report (closed, tk-landed, already recorded, no branch, no commits).
 */
export const detectOutsideLanding = async (ctx: LandCtx, issue: Issue, runner: ProcessRunner = bunRunner): Promise<OutsideLanding | null> => {
  if (issue.status === 'closed' || issue.status === 'archived') return null;
  if (readLanding(issue) !== null || readOutsideLanding(issue) !== null) return null;
  const branch = text(issue.branch);
  const base = text(record(issue.metadata['changeset'])?.['base']);
  if (branch === null || base === null) return null;
  const mainRoot = await mainRootOf(ctx.root, runner);
  if (!(await gitBranchExists(mainRoot, branch, runner))) return null;
  const ahead = await git(mainRoot, ['rev-list', '--count', `${base}..${branch}`], runner);
  if (ahead === null || Number(ahead) === 0) return null;
  if (!(await gitIsMergedToBase(mainRoot, base, branch, runner))) return null;
  const baseBranch = await baseBranchOf(mainRoot, issue, runner);
  const branchHead = await gitBranchHead(mainRoot, branch, runner);
  if (baseBranch === null || branchHead === null) return null;
  const merges = await git(mainRoot, ['rev-list', '--merges', '--ancestry-path', '--reverse', `${branchHead}..${baseBranch}`], runner);
  const commit = merges?.split('\n').find((line) => line !== '') ?? branchHead;
  return { commit, branchHead, baseBranch, at: new Date().toISOString() };
};

/**
 * `detectOutsideLanding` plus the record: `metadata.landedOutside` and a
 * "landed outside tk close at <sha>" note. Returns the (possibly updated)
 * issue; recorded once per round.
 */
export const recordOutsideLanding = async (uow: IssueUnitOfWork, ctx: LandCtx, issue: Issue, runner: ProcessRunner = bunRunner): Promise<Issue> => {
  const found = await detectOutsideLanding(ctx, issue, runner);
  if (found === null) return issue;
  const note = `landed outside tk close at ${short(found.commit)} (branch ${issue.branch ?? ''} merged into ${found.baseBranch} by hand)`;
  const next: Issue = { ...issue, notes: [issue.notes, note].filter(Boolean).join('\n'), metadata: { ...issue.metadata, landedOutside: found }, updatedAt: new Date() };
  const saved = await uow.save(next);
  if (!saved.ok) throw new MessageError('save failed');
  return next;
};

/** Sweeps every task with a live branch (git hooks, `tk landed`); returns the ones newly recorded. */
export const recordOutsideLandings = async (uow: IssueUnitOfWork, ctx: LandCtx, issues: readonly Issue[], runner: ProcessRunner = bunRunner): Promise<readonly Issue[]> => {
  const recorded: Issue[] = [];
  for (const issue of issues) {
    if (text(issue.branch) === null) continue;
    const next = await recordOutsideLanding(uow, ctx, issue, runner);
    if (next !== issue) recorded.push(next);
  }
  return recorded;
};

/** Earlier rounds of the task, oldest first (`metadata.rounds`). */
export const readRounds = (issue: Issue): readonly Record<string, JsonValue>[] => {
  const raw = issue.metadata['rounds'];
  return Array.isArray(raw) ? raw.filter((entry): entry is Record<string, JsonValue> => record(entry) !== null) : [];
};

/**
 * True when the task's current round reached its base: tk landed it
 * (`metadata.landed`) or it was merged by hand (`metadata.landedOutside`,
 * recorded by every close, show and finish before this runs). A closed task
 * whose branch merely vanished is not assumed landed: it may have been deleted
 * unmerged.
 */
const isLanded = (issue: Issue): boolean => readLanding(issue) !== null || readOutsideLanding(issue) !== null;

/**
 * Applies the reopen policy. Returns the issue to reopen: unchanged when its
 * branch never landed (today's status-only reopen), or with the landed round
 * archived and the pins cleared (`fresh`). Throws a `MessageError` for
 * `refuse`, or when the old branch/worktree cannot be removed safely.
 */
export const startFreshRound = async (ctx: LandCtx, issue: Issue, runner: ProcessRunner = bunRunner): Promise<Issue> => {
  const hit = await detectOutsideLanding(ctx, issue, runner);
  const probe: Issue = hit === null ? issue : { ...issue, metadata: { ...issue.metadata, landedOutside: hit } };
  if (!isLanded(probe)) return issue;
  if ((await readReopenMode(ctx.tasksDir)) === 'refuse') {
    throw new MessageError(`cannot reopen ${issue.id}: its branch was already landed (reopen.mode is "refuse"). Create a follow-up task instead: tk create "<follow-up title>" and \`tk dep add <new-id> ${issue.id}\` if it depends on this one`);
  }
  const mainRoot = await mainRootOf(ctx.root, runner);
  const changeset = record(probe.metadata['changeset']);
  const landing = readLanding(probe);
  const outside = readOutsideLanding(probe);
  const branch = text(probe.branch);
  const worktree = text(probe.metadata['worktree']);
  if (branch !== null) {
    const outcome = await pruneClosedWorktree(mainRoot, { path: worktree ?? '', branch, base: text(changeset?.['base']), ...(landedProof(probe) !== undefined ? { landed: landedProof(probe)! } : {}) }, runner);
    if (!outcome.pruned && outcome.alreadyPruned !== true)
      throw new MessageError(`cannot start a fresh round for ${issue.id}: ${outcome.reason ?? 'the old branch could not be removed'}. Resolve it (or remove the worktree with \`tk worktree remove\`) and reopen again`);
  }
  const round: Record<string, JsonValue> = {
    round: readRounds(issue).length + 1,
    reopenedAt: new Date().toISOString(),
    branch,
    base: text(changeset?.['base']),
    baseBranch: text(changeset?.['baseBranch']) ?? landing?.baseBranch ?? outside?.baseBranch ?? null,
    landed: landing,
    landedOutside: outside,
    changeset: changeset as Record<string, JsonValue> | null,
  };
  const metadata: Record<string, JsonValue> = { ...probe.metadata, rounds: [...readRounds(issue), round] };
  for (const key of ['landed', 'landedOutside', 'changeset', 'worktree', 'worktreePruned', 'report']) delete metadata[key];
  return { ...probe, branch: null, metadata, notes: [probe.notes, `reopened: round ${round['round'] as number} landed${landing !== null ? ` at ${short(landing.commit)}` : outside !== null ? ` outside tk close at ${short(outside.commit)}` : ''}; \`tk work ${issue.id}\` starts a fresh branch from the current base`].filter(Boolean).join('\n') };
};
