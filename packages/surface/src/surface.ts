import { openSurfaceStore, type SurfaceOptions, type SurfaceStore } from './store.js';
import type { Issue } from '@tasks/domain';
import { rootFrom } from './discover.js';
import type { Metadata } from '@tasks/domain';

export * from './errors.js';
export * from './store.js';
export * from './envelope.js';
export type { CreateInput } from './operations/create.js';
export * from './operations/query.js';
export * from './operations/mutate.js';
export * from './operations/sprint.js';
export * from './operations/deps.js';
export * from './operations/comments.js';
export * from './operations/review-comments.js';
export * from './operations/views.js';
export * from './watch/protocol.js';

import { createIssue, type CreateInput } from './operations/create.js';
import {
  showIssue, listIssues, readyIssues, blockedIssues, searchIssues, queryIssues,
  staleIssues, orphanIssues, childrenOf, epicView, type ListOptions,
} from './operations/query.js';
import {
  updateIssue, changeStatus, deferIssue, undeferIssue, claimIssue, assignIssue,
  setPriority, addLabel, removeLabel, appendNote, markDuplicate, markSuperseded,
  closeMany, renameIssue, deleteIssues, attachFile, detachFile, archiveIssue, unarchiveIssue,
  type UpdatePatch, type StatusChange,
} from './operations/mutate.js';
import { syncReportOf } from './operations/sync-store.js';
import { finishIssue, type FinishIssueResult } from './operations/finish.js';
import { changesOf } from './operations/changes.js';
import {
  listSprints, startSprint, closeSprint, sprintAdd, sprintRemove, sprintMove,
} from './operations/sprint.js';
import { depList, depAdd, depRemove, link, type DependencyRow } from './operations/deps.js';
import { addComment, commentsOf } from './operations/comments.js';
import { reviewCommentList, reviewCommentSend, reviewCommentSetStatus } from './operations/review-comments.js';
import { messageAnswer, messageInbox, messageList, messageSend, type MessageAnswerInput, type MessageSendInput, type OpenMessagesOptions } from './operations/task-messages.js';
import {
  leaseAcquire, leaseList, leaseRelease, leaseRenew,
  type LeaseAcquireInput, type LeaseOutcome, type LeaseReleaseInput, type LeaseRenewInput,
} from './operations/leases.js';
import type { LeaseRow } from './leases.js';
import { attachEvidence, evidenceRead, detachBlob, type BlobAttach, type BlobDetach, type EvidenceOptions, type EvidenceRead, type NamedContent } from './operations/attachments.js';
import {
  allIssues, counts, stats, boardTree, dependencyGraph, duplicatePairs,
  lintIssues,
} from './operations/views.js';
import type { WatchSubscription } from './watch/protocol.js';
import { spawnWatchChild, type WatchHandle } from './watch/core.js';
import {
  inboxEntries, markInboxArchived, markInboxRead, readActivity, readInboxMarkers,
  readRuntimeRegistry, type ActivityRow, type InboxEntry, type InboxMarkers, type RuntimeRow,
} from './runtime.js';
import { MessageError, appErrorMessage } from './errors.js';
import { taskSessions, type SessionRow } from './operations/sessions.js';

/** Inbox listing result: derived entries plus the persisted markers behind them. */
export interface InboxSnapshot {
  readonly entries: readonly InboxEntry[];
  readonly markers: InboxMarkers;
}

/**
 * Watch child entry script shipped next to the surface (bundled into the
 * extension's dist; for the CLI it is the surface package's own bin).
 */
export const watchChildScript = (): string => new URL('./watch/child-entry.ts', import.meta.url).pathname;

/**
 * The typed Tasks surface: one factory consumed by the tk CLI and the pi/omp
 * extension. Every method returns wire-JSON-safe values and surfaces errors as
 * `SurfaceError` (never throws across the boundary; thrown `MessageError`s
 * inside transactions are classified first).
 */
export interface TasksSurface {
  readonly store: SurfaceStore;

  // create
  create(input: CreateInput): ReturnType<typeof createIssue>;
  // query
  show(id: string): ReturnType<typeof showIssue>;
  list(options?: ListOptions): ReturnType<typeof listIssues>;
  ready(options?: ListOptions & { readonly claim?: boolean }): ReturnType<typeof readyIssues>;
  blocked(): ReturnType<typeof blockedIssues>;
  search(text: string): ReturnType<typeof searchIssues>;
  query(expression: string): ReturnType<typeof queryIssues>;
  stale(days: number): ReturnType<typeof staleIssues>;
  orphans(): ReturnType<typeof orphanIssues>;
  children(id: string): ReturnType<typeof childrenOf>;
  epic(id: string): ReturnType<typeof epicView>;
  /** Counts-only stat card data (`resolveChanges` ladder) or null; never a diff. Not-found like `show`. */
  changes(id: string): ReturnType<typeof changesOf>;
  /** Read-only branch standing against the base (ahead/behind, predicted conflict, sync in progress). Never touches a working tree. */
  syncReport(id: string): ReturnType<typeof syncReportOf>;
  // mutate
  update(id: string, patch: UpdatePatch): ReturnType<typeof updateIssue>;
  status(id: string, change: StatusChange): ReturnType<typeof changeStatus>;
  finish(id: string, session: string): FinishIssueResult;
  defer(id: string, until?: string): ReturnType<typeof deferIssue>;
  undefer(id: string): ReturnType<typeof undeferIssue>;
  archive(id: string): ReturnType<typeof archiveIssue>;
  unarchive(id: string): ReturnType<typeof unarchiveIssue>;
  claim(id: string): ReturnType<typeof claimIssue>;
  assign(id: string, assignee: string): ReturnType<typeof assignIssue>;
  priority(id: string, priority: number): ReturnType<typeof setPriority>;
  labelAdd(id: string, label: string): ReturnType<typeof addLabel>;
  labelRemove(id: string, label: string): ReturnType<typeof removeLabel>;
  note(id: string, body: string): ReturnType<typeof appendNote>;
  duplicate(id: string, canonical: string): ReturnType<typeof markDuplicate>;
  supersede(id: string, replacement: string): ReturnType<typeof markSuperseded>;
  closeMany(ids: readonly string[], reason?: string): ReturnType<typeof closeMany>;
  rename(from: string, to: string): ReturnType<typeof renameIssue>;
  delete(ids: readonly string[]): ReturnType<typeof deleteIssues>;
  // deps
  depList(id: string, direction?: 'up' | 'down'): ReturnType<typeof depList>;
  depAdd(id: string, target: string, type?: string): ReturnType<typeof depAdd>;
  depRemove(id: string, target: string, type?: string): ReturnType<typeof depRemove>;
  link(id1: string, id2: string, type?: string): ReturnType<typeof link>;
  // sprints
  sprintList(): ReturnType<typeof listSprints>;
  sprintStart(name: string, options?: { readonly carry?: boolean }): ReturnType<typeof startSprint>;
  sprintClose(): ReturnType<typeof closeSprint>;
  sprintAdd(id: string): ReturnType<typeof sprintAdd>;
  sprintRemove(id: string): ReturnType<typeof sprintRemove>;
  sprintMove(id: string, target: string): ReturnType<typeof sprintMove>;
  // comments
  note(id: string, body: string): ReturnType<typeof appendNote>;
  attach(id: string, path: string, metadata?: Metadata): ReturnType<typeof attachFile>;
  detach(id: string, path: string): ReturnType<typeof detachFile>;
  /** Detach a blob-backed attachment (bytes removed; comments keep the `evidence:` reference). */
  detachBlob(id: string, ref: string): BlobDetach;
  /** Ingest named content as an evidence blob (mime from the name; same name replaces in place); `options.kind` tags it mock / before / after. */
  attachEvidence(id: string, content: NamedContent, options?: EvidenceOptions): BlobAttach;
  comments(id: string): ReturnType<typeof commentsOf>;
  comment(id: string, body: string): ReturnType<typeof addComment>;
  /** Review comments of a task: cards (location, author, body, status) plus counts. */
  reviewComments(id: string): ReturnType<typeof reviewCommentList>;
  /** Explicit batched send: open comments become sent and come back as cards. */
  reviewCommentsSend(id: string, only?: readonly string[]): ReturnType<typeof reviewCommentSend>;
  /** Resolve, dismiss, or reopen one review comment. */
  reviewCommentStatus(id: string, commentId: string, status: string): ReturnType<typeof reviewCommentSetStatus>;
  /** Send a message (markdown, `:::question` blocks become questions) on a task from an agent session. */
  messageSend(id: string, input: MessageSendInput): ReturnType<typeof messageSend>;
  /** A task's messages with open/answered state and counts. */
  messageList(id: string): ReturnType<typeof messageList>;
  /** Answer a message: picks/text per question key plus an optional note, in one reply. */
  messageAnswer(id: string, thread: string, input: MessageAnswerInput): ReturnType<typeof messageAnswer>;
  /** Open agent messages across this workspace's tasks (with questions; `all` adds plain ones), newest first. */
  messageInbox(options?: OpenMessagesOptions): ReturnType<typeof messageInbox>;
  /** Read stored blob bytes for an evidence ref (`evidence:<id>`, bare id, or name); null when unknown. */
  evidenceRead(id: string, ref: string): EvidenceRead;
  // views
  all(): ReturnType<typeof allIssues>;
  counts(): ReturnType<typeof counts>;
  stats(): ReturnType<typeof stats>;
  tree(options: TreeOptionsShim): ReturnType<typeof boardTree>;
  graph(): ReturnType<typeof dependencyGraph>;
  duplicates(minSimilarity?: number): ReturnType<typeof duplicatePairs>;
  lint(options?: Parameters<typeof lintIssues>[1]): ReturnType<typeof lintIssues>;
  // watch
  watch(subscription: WatchSubscription): WatchHandle;
  // runtime + inbox (read-side over the registry and stored runs)
  runtimeList(): Promise<readonly RuntimeRow[]>;
  runtimeActivity(options?: { readonly limit?: number }): Promise<readonly ActivityRow[]>;
  inbox(options?: { readonly all?: boolean }): Promise<InboxSnapshot>;
  inboxRead(runId: string): Promise<InboxMarkers>;
  inboxArchive(runId: string): Promise<InboxMarkers>;
  /** Agent runs on one task (stored runs + `tk finish` session), newest first; `[]` for unknown ids. */
  taskSessions(issueId: string): Promise<readonly SessionRow[]>;
  // leases (advisory holds on shared machine resources; the busy kind is `conflict`)
  leaseAcquire(input: LeaseAcquireInput): Promise<LeaseOutcome<LeaseRow>>;
  leaseList(): Promise<LeaseOutcome<readonly LeaseRow[]>>;
  leaseRelease(input: LeaseReleaseInput): Promise<LeaseOutcome<{ readonly released: true }>>;
  leaseRenew(input: LeaseRenewInput): Promise<LeaseOutcome<LeaseRow>>;
}

type TreeOptionsShim = Parameters<typeof boardTree>[1];

export const createSurface = async (options: SurfaceOptions = {}): Promise<TasksSurface> => {
  const root = options.root ?? (await rootFrom(process.cwd()));
  if (root === null) throw new Error('no tasks workspace found; run tk init');
  const store = await openSurfaceStore(root, options);
  return {
    store,
    create: (input) => createIssue(store, input),
    show: (id) => showIssue(store, id),
    list: (options) => listIssues(store, options),
    ready: (options) => readyIssues(store, options),
    blocked: () => blockedIssues(store),
    search: (text) => searchIssues(store, text),
    query: (expression) => queryIssues(store, expression),
    stale: (days) => staleIssues(store, days),
    orphans: () => orphanIssues(store),
    children: (id) => childrenOf(store, id),
    epic: (id) => epicView(store, id),
    changes: (id) => changesOf(store, id),
    syncReport: (id) => syncReportOf(store, id),
    update: (id, patch) => updateIssue(store, id, patch),
    status: (id, change) => changeStatus(store, id, change),
    finish: (id, session) => finishIssue(store, id, session),
    defer: (id, until) => deferIssue(store, id, until),
    undefer: (id) => undeferIssue(store, id),
    archive: (id) => archiveIssue(store, id),
    unarchive: (id) => unarchiveIssue(store, id),
    claim: (id) => claimIssue(store, id),
    assign: (id, assignee) => assignIssue(store, id, assignee),
    priority: (id, priority) => setPriority(store, id, priority),
    labelAdd: (id, label) => addLabel(store, id, label),
    labelRemove: (id, label) => removeLabel(store, id, label),
    note: (id, body) => appendNote(store, id, body),
    attach: (id, path, metadata) => attachFile(store, id, path, metadata),
    detach: (id, path) => detachFile(store, id, path),
    detachBlob: (id, ref) => detachBlob(store, id, ref),
    attachEvidence: (id, content, options) => attachEvidence(store, id, [content], options),
    duplicate: (id, canonical) => markDuplicate(store, id, canonical),
    supersede: (id, replacement) => markSuperseded(store, id, replacement),
    closeMany: (ids, reason) => closeMany(store, ids, reason),
    rename: (from, to) => renameIssue(store, from, to),
    delete: (ids) => deleteIssues(store, ids),
    depList: (id, direction) => depList(store, id, direction),
    depAdd: (id, target, type) => depAdd(store, id, target, type),
    depRemove: (id, target, type) => depRemove(store, id, target, type),
    link: (id1, id2, type) => link(store, id1, id2, type),
    sprintList: () => listSprints(store),
    sprintStart: (name, options) => startSprint(store, name, options),
    sprintClose: () => closeSprint(store),
    sprintAdd: (id) => sprintAdd(store, id),
    sprintRemove: (id) => sprintRemove(store, id),
    sprintMove: (id, target) => sprintMove(store, id, target),
    all: () => allIssues(store),
    counts: () => counts(store),
    stats: () => stats(store),
    comment: (id, body) => addComment(store, id, body),
    comments: (id) => commentsOf(store, id),
    reviewComments: (id) => reviewCommentList(store, id),
    reviewCommentsSend: (id, only) => reviewCommentSend(store, id, only),
    reviewCommentStatus: (id, commentId, status) => reviewCommentSetStatus(store, id, commentId, status),
    messageSend: (id, input) => messageSend(store, id, input),
    messageList: (id) => messageList(store, id),
    messageAnswer: (id, thread, input) => messageAnswer(store, id, thread, input),
    messageInbox: (options) => messageInbox(store, options),
    evidenceRead: (id, ref) => evidenceRead(store, id, ref),
    tree: (options) => boardTree(store, options),
    graph: () => dependencyGraph(store),
    duplicates: (minSimilarity) => duplicatePairs(store, minSimilarity),
    lint: (options) => lintIssues(store, options),
    watch: (subscription) => spawnWatchChild({ watchScript: watchChildScript(), root: store.root, subscription, onEvent: () => {} }),
    runtimeList: () => readRuntimeRegistry(store.tasksDir),
    runtimeActivity: (options) => readActivity(store.tasksDir, options?.limit),
    inbox: async (options) => {
      const markers = await readInboxMarkers(store.tasksDir);
      const runs = await store.transact(async (uow) => {
        const page = await uow.listRuns();
        if (!page.ok) throw new MessageError(appErrorMessage(page.error));
        return page.value;
      });
      if (!runs.ok) throw new MessageError(runs.error.message);
      const entries = inboxEntries(runs.value, markers);
      return { entries: options?.all === true ? entries : entries.filter((entry) => markers.archived[entry.runId] !== true), markers };
    },
    inboxRead: async (runId) => { await markInboxRead(store.tasksDir, runId); return readInboxMarkers(store.tasksDir); },
    inboxArchive: async (runId) => { await markInboxArchived(store.tasksDir, runId); return readInboxMarkers(store.tasksDir); },
    taskSessions: (issueId) => taskSessions(store, issueId),
    leaseAcquire: (input) => leaseAcquire(store, input),
    leaseList: () => leaseList(store),
    leaseRelease: (input) => leaseRelease(store, input),
    leaseRenew: (input) => leaseRenew(store, input),
  };
};
