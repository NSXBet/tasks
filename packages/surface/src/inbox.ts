import { mergeFanoutLists, type FanoutEnvelope, type FanoutListable, type FanoutSkipped, type ProjectItem, type ProjectRef } from './fanout.js';

/**
 * Inbox model, shared by the TUI and the web: the cross-project "open work"
 * list. Data comes from a rootless `issue.list` fan-out (assembled in the
 * daemon); everything here is pure shaping so both front ends agree on which
 * statuses count as open work, how rows are ordered and what a filter means.
 */

/** What an Inbox row needs from an issue (store object or wire JSON). */
export interface InboxIssue extends FanoutListable {
  readonly title: string;
  readonly status: string;
}

/** Statuses that are not open work: the same set the task view's TASKS column parks. */
export const INBOX_PARKED_STATUSES: ReadonlySet<string> = new Set(['closed', 'archived', 'deferred']);

export const isOpenWork = (issue: Pick<InboxIssue, 'status'>): boolean => !INBOX_PARKED_STATUSES.has(issue.status);

/** `tasks-1a2b3c` -> `tasks`: the registry key without its hash suffix. */
export const shortProjectKey = (key: string): string => key.replace(/-[0-9a-f]{6}$/, '');

export interface InboxRow {
  readonly project: ProjectRef;
  /** Short project key for display. */
  readonly shortKey: string;
  readonly id: string;
  readonly qualifiedId: string;
  readonly status: string;
  readonly title: string;
  readonly updatedAt: Date | null;
}

export interface InboxModel {
  /** Open work across the (filtered) projects, newest-updated first. */
  readonly rows: readonly InboxRow[];
  readonly skipped: readonly FanoutSkipped[];
}

const toDate = (value: Date | string | number | null | undefined): Date | null => {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * Build the Inbox from a rootless `issue.list` result: merge (newest updated
 * first), keep open work, narrow to `filter` (a registry key; null = all projects).
 */
export const buildInbox = (result: FanoutEnvelope<readonly InboxIssue[]>, filter: string | null = null): InboxModel => {
  const merged = mergeFanoutLists(result);
  const rows = merged.items
    .filter((item: ProjectItem<InboxIssue>) => isOpenWork(item) && (filter === null || item.project.key === filter))
    .map((item): InboxRow => ({
      project: item.project,
      shortKey: shortProjectKey(item.project.key),
      id: item.id,
      qualifiedId: item.qualifiedId,
      status: item.status,
      title: item.title,
      updatedAt: toDate(item.updatedAt),
    }));
  return { rows, skipped: merged.skipped };
};

/**
 * The filter an Inbox starts on: the project the front end was started in
 * (its registry key), else null = all projects. `workspaces` is the registry
 * (`workspaces.list`); a root that is not registered starts on all.
 */
export const initialInboxFilter = (root: string | null, workspaces: readonly { readonly key: string; readonly path: string }[]): string | null =>
  root === null ? null : workspaces.find((w) => w.path === root)?.key ?? null;

/** One-line `skipped` summary for a dim notice; null when nothing was skipped. */
export const skippedLine = (skipped: readonly FanoutSkipped[]): string | null =>
  skipped.length === 0 ? null : `skipped ${skipped.length}: ${skipped.map((s) => `${shortProjectKey(s.key)} (${s.error.kind})`).join(', ')}`;
