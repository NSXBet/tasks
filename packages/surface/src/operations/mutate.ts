import type { MergeStrategy } from '@tasks/git';
import type { AgentId, Issue, IssueAttachment, Run } from '@tasks/domain';
import { issuePriority, issueTitle, issueDescription, issueId, dependencyTarget, isBlobAttachment, IssueAttachmentSchema } from '@tasks/domain';
import { activeRun, applyRunSideEffects, err, nextRunId, ok, type IssueUnitOfWork, type Result } from '@tasks/application';
import type { SurfaceStore } from '../store.js';
import { getOrThrow } from '../store.js';
import { MessageError } from '../errors.js';
import { freezeChangesetUow } from './changeset.js';
import { pruneIssueWorktree } from './prune.js';
import { landOnClose, refuseUnlandedClose } from './merge.js';
import { refuseSyncInProgress } from './sync.js';
import { recordOutsideLanding, startFreshRound } from './rounds.js';

const now = (): Date => new Date();
const changed = (issue: Issue, patch: Partial<Issue>): Issue => ({ ...issue, ...patch, updatedAt: now() });


export interface UpdatePatch {
  readonly title?: string;
  readonly description?: string;
  readonly priority?: number;
  readonly type?: string;
  readonly assignee?: string | null;
  readonly owner?: string | null;
  readonly acceptanceCriteria?: string | null;
  readonly design?: string | null;
  readonly specId?: string | null;
  readonly estimate?: number | null;
  readonly externalRef?: string | null;
  readonly branch?: string | null;
  readonly parent?: string | null;
  readonly notes?: string | null;
  readonly dueAt?: string | null;
  readonly status?: string;
  /** Replace the full attachment list; empty array clears. */
  readonly attachments?: readonly IssueAttachment[];
}

/** Path-attach core (deduped by path); metadata optional. */
export const attachPathUow = async (uow: IssueUnitOfWork, id: string, path: string, metadata?: IssueAttachment['metadata']): Promise<Issue> => {
  const issue = await getOrThrow(uow, id);
  if (issue.attachments.some(attachment => !isBlobAttachment(attachment) && attachment.path === path)) return issue;
  const attachment = IssueAttachmentSchema.parse({ path, ...(metadata === undefined ? {} : { metadata }) });
  const next = changed(issue, { attachments: [...issue.attachments, attachment] });
  const saved = await uow.save(next);
  if (!saved.ok) throw new MessageError('save failed');
  return next;
};

/** Attach a file path (deduped by path); metadata optional. */
export const attachFile = (store: SurfaceStore, id: string, path: string, metadata?: IssueAttachment['metadata']) => store.transact(async (uow) => attachPathUow(uow, id, path, metadata));

/** Path-detach core (no-op when absent). */
export const detachPathUow = async (uow: IssueUnitOfWork, id: string, path: string): Promise<Issue> => {
  const issue = await getOrThrow(uow, id);
  const attachments = issue.attachments.filter(attachment => isBlobAttachment(attachment) || attachment.path !== path);
  if (attachments.length === issue.attachments.length) return issue;
  const next = changed(issue, { attachments });
  const saved = await uow.save(next);
  if (!saved.ok) throw new MessageError('save failed');
  return next;
};

/** Remove one attachment by path; no-op when absent. */
export const detachFile = (store: SurfaceStore, id: string, path: string) => store.transact(async (uow) => detachPathUow(uow, id, path));

const nullableString = (value: string | null | undefined): string | null | undefined => value === '' ? null : value;

const parseDate = (value: string | undefined | null): Date | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null || value === '' || value === 'null') return null;
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) throw new MessageError(`invalid date: ${value}`);
  return date;
};

export const updateIssue = (store: SurfaceStore, id: string, patch: UpdatePatch) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, id);
  const next: Partial<Issue> = {};
  if (patch.title !== undefined) next.title = issueTitle(patch.title);
  if (patch.description !== undefined) next.description = issueDescription(patch.description);
  if (patch.priority !== undefined) next.priority = issuePriority(patch.priority);
  if (patch.type !== undefined) next.type = patch.type;
  if (patch.assignee !== undefined) next.assignee = nullableString(patch.assignee ?? undefined) ?? patch.assignee;
  if (patch.owner !== undefined) next.owner = nullableString(patch.owner ?? undefined) ?? patch.owner;
  if (patch.acceptanceCriteria !== undefined) next.acceptanceCriteria = nullableString(patch.acceptanceCriteria) ?? null;
  if (patch.design !== undefined) next.design = nullableString(patch.design) ?? null;
  if (patch.specId !== undefined) next.specId = nullableString(patch.specId) ?? null;
  if (patch.estimate !== undefined) next.estimate = patch.estimate;
  if (patch.externalRef !== undefined) next.externalRef = nullableString(patch.externalRef) ?? null;
  if (patch.branch !== undefined) next.branch = nullableString(patch.branch) ?? null;
  if (patch.notes !== undefined) next.notes = patch.notes;
  if (patch.attachments !== undefined) next.attachments = patch.attachments.map(attachment => IssueAttachmentSchema.parse(attachment));
  const due = parseDate(patch.dueAt);
  if (due !== undefined) next.dueAt = due;
  if (patch.status !== undefined) next.status = patch.status;
  const result = changed(issue, next);
  const saved = await uow.save(result);
  if (!saved.ok) throw new MessageError('save failed');
  if (patch.status !== undefined) await applyRunSideEffects(uow, result, issue.status, patch.status, now());
  return result;
});

export interface StatusChange {
  readonly status: string;
  readonly reason?: string;
  /** Close of an approved task skips landing the branch (`tk close --no-merge`). */
  readonly noMerge?: boolean;
  /** Land with this strategy instead of `merge.strategy` (`tk close --strategy`). */
  readonly strategy?: MergeStrategy;
  /** Close a not-approved task even though its branch has unmerged commits (`tk close --force`). */
  readonly force?: boolean;
}

/** close/reopen/set-state: sets status plus startedAt/closedAt side effects. */
export const changeStatus = (store: SurfaceStore, id: string, change: StatusChange) => store.transact(async (uow) => {
  let issue = await getOrThrow(uow, id);
  const status = change.status;
  // Closing an approved task lands its branch first (`merge.onClose`, default on);
  // a refusal throws, rolling back the transaction so the task stays approved.
  if (status === 'closed') {
    const ctx = { root: store.root, tasksDir: store.tasksDir };
    await refuseSyncInProgress(ctx, issue, 'close');
    issue = await recordOutsideLanding(uow, ctx, issue);
    await refuseUnlandedClose(ctx, issue, { force: change.force === true });
    const landed = await landOnClose(uow, ctx, issue, { ...(change.noMerge === true ? { noMerge: true } : {}), ...(change.strategy !== undefined ? { strategy: change.strategy } : {}) });
    if (landed !== null) issue = landed.issue;
  }
  // D16: reopening a landed task starts a fresh round (or is refused, `reopen.mode`).
  if (status === 'open' && issue.status === 'closed') issue = await startFreshRound({ root: store.root, tasksDir: store.tasksDir }, issue);
  let next = changed(issue, {
    status,
    closedAt: status === 'closed' ? now() : null,
    startedAt: status === 'in_progress' ? issue.startedAt ?? now() : issue.startedAt,
  });
  if (change.reason !== undefined && change.reason !== '') {
    next = { ...next, notes: [issue.notes, change.reason].filter(Boolean).join('\n') };
  }
  // CHG-02: a close freezes the terminal changeset snapshot exactly once —
  // derived live, never caller input; merge before the single save.
  const frozen = await freezeChangesetUow(uow, { cwd: store.root }, next, status);
  if (frozen !== null) next = { ...next, metadata: { ...next.metadata, changeset: frozen } };
  const saved = await uow.save(next);
  if (!saved.ok) throw new MessageError('save failed');
  await applyRunSideEffects(uow, next, issue.status, status, now());
  // Step 11 (gw port): auto-prune the recorded worktree on close — safety
  // checks first, removal second; failures are recorded, never fatal to the close.
  if (status === 'closed') {
    const pruned = await pruneIssueWorktree({ root: store.root, tasksDir: store.tasksDir }, uow, next);
    if (pruned !== null) return { ...next, metadata: { ...next.metadata, worktreePruned: pruned } };
  }
  return next;
});

export const deferIssue = (store: SurfaceStore, id: string, until?: string) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, id);
  const target = until === undefined || until === ''
    ? new Date(Date.now() + 86_400_000)
    : (parseDate(until) ?? new Date(Date.now() + 86_400_000));
  const result = changed(issue, { deferUntil: target, status: 'deferred' });
  const saved = await uow.save(result);
  if (!saved.ok) throw new MessageError('save failed');
  return result;
});

export const undeferIssue = (store: SurfaceStore, id: string) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, id);
  const result = changed(issue, { deferUntil: null, status: 'open' });
  const saved = await uow.save(result);
  if (!saved.ok) throw new MessageError('save failed');
  return result;
});

/** Archive (icebox): hide from default views without deleting; the prior status is kept in `metadata.archivedFrom`. */
export const archiveIssue = (store: SurfaceStore, id: string) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, id);
  if (issue.status === 'archived') return issue;
  const result = changed(issue, { status: 'archived', metadata: { ...issue.metadata, archivedFrom: issue.status } });
  const saved = await uow.save(result);
  if (!saved.ok) throw new MessageError('save failed');
  return result;
});

/** Restore an archived issue to the status it had when archived (open when unknown). */
export const unarchiveIssue = (store: SurfaceStore, id: string) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, id);
  if (issue.status !== 'archived') return issue;
  const from = issue.metadata['archivedFrom'];
  const metadata = { ...issue.metadata };
  delete metadata['archivedFrom'];
  const result = changed(issue, { status: typeof from === 'string' && from !== 'archived' ? from : 'open', metadata });
  const saved = await uow.save(result);
  if (!saved.ok) throw new MessageError('save failed');
  return result;
});

export const claimIssue = (store: SurfaceStore, id: string) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, id);
  const claimed = await uow.claimReady(issue.id, store.actor);
  if (!claimed.ok) throw new MessageError('claim failed: issue not ready or taken');
  return claimed.value;
});

export const assignIssue = (store: SurfaceStore, id: string, assignee: string) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, id);
  const result = changed(issue, { assignee });
  const saved = await uow.save(result);
  if (!saved.ok) throw new MessageError('save failed');
  return result;
});

export const setPriority = (store: SurfaceStore, id: string, priority: number) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, id);
  const result = changed(issue, { priority: issuePriority(priority) });
  const saved = await uow.save(result);
  if (!saved.ok) throw new MessageError('save failed');
  return result;
});

export const addLabel = (store: SurfaceStore, id: string, label: string) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, id);
  const result = changed(issue, { labels: [...new Set([...issue.labels, label])] });
  const saved = await uow.save(result);
  if (!saved.ok) throw new MessageError('save failed');
  return result;
});

export const removeLabel = (store: SurfaceStore, id: string, label: string) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, id);
  const result = changed(issue, { labels: issue.labels.filter((value) => value !== label) });
  const saved = await uow.save(result);
  if (!saved.ok) throw new MessageError('save failed');
  return result;
});

export const appendNote = (store: SurfaceStore, id: string, body: string) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, id);
  const result = changed(issue, { notes: [issue.notes, body].filter(Boolean).join('\n') });
  const saved = await uow.save(result);
  if (!saved.ok) throw new MessageError('save failed');
  return result;
});

export const markDuplicate = (store: SurfaceStore, id: string, canonical: string) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, id);
  await getOrThrow(uow, canonical);
  const result = changed(issue, { status: 'closed', closedAt: now(), notes: [issue.notes, `Duplicate of ${canonical}`].filter(Boolean).join('\n') });
  // Changeset freeze (CHG-02, WR-01): duplicate-close freezes exactly once, like changeStatus.
  const frozen = await freezeChangesetUow(uow, { cwd: store.root }, result, 'closed');
  const merged = frozen === null ? result : { ...result, metadata: { ...result.metadata, changeset: frozen } };
  const saved = await uow.save(merged);
  if (!saved.ok) throw new MessageError('save failed');
  const pruned = await pruneIssueWorktree({ root: store.root, tasksDir: store.tasksDir }, uow, merged);
  return pruned === null ? merged : { ...merged, metadata: { ...merged.metadata, worktreePruned: pruned } };
});

export const markSuperseded = (store: SurfaceStore, id: string, replacement: string) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, id);
  await getOrThrow(uow, replacement);
  const result = changed(issue, { status: 'closed', closedAt: now(), notes: [issue.notes, `Superseded by ${replacement}`].filter(Boolean).join('\n') });
  // Changeset freeze (CHG-02, WR-01): supersede-close freezes exactly once, like changeStatus.
  const frozen = await freezeChangesetUow(uow, { cwd: store.root }, result, 'closed');
  const merged = frozen === null ? result : { ...result, metadata: { ...result.metadata, changeset: frozen } };
  const saved = await uow.save(merged);
  if (!saved.ok) throw new MessageError('save failed');
  const pruned = await pruneIssueWorktree({ root: store.root, tasksDir: store.tasksDir }, uow, merged);
  return pruned === null ? merged : { ...merged, metadata: { ...merged.metadata, worktreePruned: pruned } };
});

/** `todo done`: close task-type issues with a reason note. */
export const closeMany = (store: SurfaceStore, ids: readonly string[], reason = 'Completed') => store.transact(async (uow) => {
  const results: Issue[] = [];
  for (const raw of ids) {
    const issue = await getOrThrow(uow, raw);
    const result = changed(issue, { status: 'closed', closedAt: now(), notes: [issue.notes, reason].filter(Boolean).join('\n') });
    // CHG-02: same exactly-once freeze as changeStatus; todo-style closes
    // without a work record derive null and save with metadata untouched.
    const frozen = await freezeChangesetUow(uow, { cwd: store.root }, result, 'closed');
    const merged = frozen === null ? result : { ...result, metadata: { ...result.metadata, changeset: frozen } };
    const saved = await uow.save(merged);
    if (!saved.ok) throw new MessageError(`save failed for ${raw}`);
    const pruned = await pruneIssueWorktree({ root: store.root, tasksDir: store.tasksDir }, uow, merged);
    results.push(pruned === null ? merged : { ...merged, metadata: { ...merged.metadata, worktreePruned: pruned } });
  }
  return results;
});

/** `rename`: retarget parents and dependencies referencing the old id. */
export const renameIssue = (store: SurfaceStore, from: string, to: string) => store.transact(async (uow) => {
  const issue = await getOrThrow(uow, from);
  const existing = await uow.findById(issueId(to));
  if (existing.ok && existing.value !== null) throw new MessageError(`issue already exists: ${to}`);
  const saved = await uow.save({ ...issue, id: issueId(to), dependencies: issue.dependencies.map((edge) => ({ ...edge, issueId: issueId(to) })), updatedAt: now() });
  if (!saved.ok) throw new MessageError('save failed');
  const page = await uow.list({ limit: 100_000 });
  if (!page.ok) throw new MessageError('list failed');
  for (const other of page.value.items) {
    if (other.id === issue.id) continue;
    let touched = false;
    let next = other;
    if (other.parentId === issue.id) { next = { ...next, parentId: issueId(to) }; touched = true; }
    for (const edge of other.dependencies.filter((candidate) => candidate.target === issue.id)) {
      const removed = await uow.removeDependency(other.id, dependencyTarget(from), edge.type);
      if (!removed.ok) throw new MessageError('dependency retarget failed');
      const added = await uow.addDependency({ ...edge, target: dependencyTarget(to), issueId: other.id });
      if (!added.ok) throw new MessageError('dependency retarget failed');
    }
    if (touched) {
      const savedOther = await uow.save({ ...next, updatedAt: now() });
      if (!savedOther.ok) throw new MessageError('save failed');
    }
  }
  const deleted = await uow.delete(issue.id);
  if (!deleted.ok) throw new MessageError('delete failed');
  return { from: issue.id, to: issueId(to) };
});

/** `delete`: remove issues and their references. */
export const deleteIssues = (store: SurfaceStore, ids: readonly string[]) => store.transact(async (uow) => {
  if (ids.length === 0) throw new MessageError('delete requires at least one id');
  for (const raw of ids) await getOrThrow(uow, raw);
  for (const raw of ids) {
    const deleted = await uow.delete(issueId(raw));
    if (!deleted.ok) throw new MessageError(`delete failed for ${raw}`);
  }
  return ids;
});
