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

/* ------------------------------------------------------------------ */
/* Message Inbox: rows are tasks, grouped as Plannotator groups threads. */
/* ------------------------------------------------------------------ */

/**
 * The Inbox's groups, in Plannotator's order (its `INBOX_SECTIONS`), plus
 * tk's own "Ready to review" for tasks handed over for review. A row is a
 * task with agent messages (plan D5: "a thread is a task"), or a task in
 * `ready-to-review`.
 *
 * - `stopped`: an open question says `Stopped:` (the agent cannot go on);
 * - `holding`: an open question names work it `Holds up:`;
 * - `waiting`: other open questions;
 * - `new`: an agent message the person has not looked at that asks nothing;
 * - `review`: the task waits for a verdict (and has no open question);
 * - `sent`: the person answered; it waits on the agent;
 * - `quiet`: read messages that ask nothing (closed by default).
 */
export type InboxGroupId = 'stopped' | 'holding' | 'waiting' | 'new' | 'review' | 'sent' | 'quiet';

export const INBOX_GROUPS: readonly { readonly id: InboxGroupId; readonly label: string }[] = [
  { id: 'stopped', label: 'Stopped on you' },
  { id: 'holding', label: 'Holding up work' },
  { id: 'waiting', label: 'Waiting on you' },
  { id: 'new', label: 'New since you looked' },
  { id: 'review', label: 'Ready to review' },
  { id: 'sent', label: 'Sent' },
  { id: 'quiet', label: 'Quiet' },
];

/** Groups a list starts closed (Plannotator closes Quiet by default). */
export const INBOX_GROUPS_CLOSED_BY_DEFAULT: ReadonlySet<InboxGroupId> = new Set(['quiet']);

/** What the grouping reads from one `message.inbox` row (wire JSON or the surface object). */
export interface InboxMessageLike {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly thread: string;
  readonly author: string;
  readonly at: string;
  readonly updatedAt: string;
  readonly state: string;
  readonly questions: readonly { readonly key: string; readonly stopped?: string; readonly holdsUp?: string }[];
  readonly unanswered: readonly string[];
}

/** What the grouping reads from one ready-to-review issue. */
export interface InboxReviewLike {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly updatedAt?: Date | string | number | null;
}

/** One Inbox row: a task, in one group. */
export interface InboxTaskRow {
  readonly project: ProjectRef;
  readonly shortKey: string;
  /** Task id (workspace-local). */
  readonly id: string;
  /** `<key>:<id>`. */
  readonly qualifiedId: string;
  readonly title: string;
  readonly status: string;
  readonly group: InboxGroupId;
  /** Who sent the newest agent message (null on a review row with no message). */
  readonly author: string | null;
  /** Time of the newest thing on the row (agent message, reply, or the task update for a review row), ISO. */
  readonly at: string | null;
  /** Time of the newest agent message (what the read marker is compared with), ISO; null without one. */
  readonly lastAgentAt: string | null;
  /** Open questions across the task's open messages. */
  readonly openQuestions: number;
  /** Message threads on the row, newest first. */
  readonly threads: readonly string[];
  /** Has something the person has not looked at (a newer agent message, or a review row updated since). */
  readonly unread: boolean;
  /** The `Stopped:` reasons of the open questions (for the row's chip). */
  readonly stopped: readonly string[];
  /** The `Holds up:` entries of the open questions. */
  readonly holdsUp: readonly string[];
}

/** Read markers: `<key>:<id>` → ISO time the person last looked at the row. */
export type InboxSeen = Readonly<Record<string, string>>;

const iso = (value: Date | string | number | null | undefined): string | null => toDate(value)?.toISOString() ?? null;
const newer = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : a > b ? a : b);

/** The group a set of a task's messages puts it in (null: no message row). Exposed for tests and the TUI. */
export const messageGroup = (messages: readonly InboxMessageLike[], unread: boolean): InboxGroupId | null => {
  if (messages.length === 0) return null;
  const open = messages.filter((message) => message.state === 'open');
  const asks = open.flatMap((message) => message.questions.filter((question) => message.unanswered.includes(question.key)));
  if (asks.length > 0) {
    if (asks.some((question) => question.stopped !== undefined && question.stopped !== '')) return 'stopped';
    if (asks.some((question) => question.holdsUp !== undefined && question.holdsUp !== '')) return 'holding';
    return 'waiting';
  }
  if (open.length > 0) return unread ? 'new' : 'quiet';
  return 'sent';
};

/**
 * Builds the Inbox: one row per task from the `message.inbox` fan-out (open
 * and answered messages) and the `issue.list {status: ready-to-review}`
 * fan-out, grouped and ordered (groups in {@link INBOX_GROUPS} order, newest
 * first inside a group). `seen` holds the person's read markers; `filter` a
 * registry key (null: all projects).
 */
export const buildMessageInbox = (
  messages: FanoutEnvelope<readonly InboxMessageLike[]>,
  reviews: FanoutEnvelope<readonly InboxReviewLike[]> | null,
  seen: InboxSeen = {},
  filter: string | null = null,
): { readonly rows: readonly InboxTaskRow[]; readonly skipped: readonly FanoutSkipped[] } => {
  type Acc = { project: ProjectRef; id: string; title: string; status: string; messages: InboxMessageLike[]; review: InboxReviewLike | null };
  const byTask = new Map<string, Acc>();
  const take = (project: ProjectRef, id: string, title: string, status: string): Acc => {
    const qualified = `${project.key}:${id}`;
    let acc = byTask.get(qualified);
    if (acc === undefined) { acc = { project, id, title, status, messages: [], review: null }; byTask.set(qualified, acc); }
    return acc;
  };
  for (const ws of messages.workspaces) {
    if (filter !== null && ws.key !== filter) continue;
    for (const message of ws.value) take({ key: ws.key, path: ws.path }, message.id, message.title, message.status).messages.push(message);
  }
  for (const ws of reviews?.workspaces ?? []) {
    if (filter !== null && ws.key !== filter) continue;
    for (const issue of ws.value) if (issue.status === 'ready-to-review') take({ key: ws.key, path: ws.path }, issue.id, issue.title, issue.status).review = issue;
  }
  const rows: InboxTaskRow[] = [];
  for (const [qualifiedId, acc] of byTask) {
    const sorted = [...acc.messages].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    const lastAgentAt = sorted.reduce<string | null>((latest, message) => newer(latest, message.at), null);
    const reviewAt = acc.review === null ? null : iso(acc.review.updatedAt);
    const at = newer(sorted[0]?.updatedAt ?? null, reviewAt);
    const mark = seen[qualifiedId] ?? null;
    const unseenSince = (time: string | null): boolean => time !== null && (mark === null || time > mark);
    const fromMessages = messageGroup(sorted, unseenSince(lastAgentAt));
    const asking = fromMessages === 'stopped' || fromMessages === 'holding' || fromMessages === 'waiting';
    const group: InboxGroupId = acc.review !== null && !asking ? 'review' : fromMessages ?? 'review';
    const open = sorted.filter((message) => message.state === 'open');
    const asks = open.flatMap((message) => message.questions.filter((question) => message.unanswered.includes(question.key)));
    rows.push({
      project: acc.project,
      shortKey: shortProjectKey(acc.project.key),
      id: acc.id,
      qualifiedId,
      title: acc.title,
      status: acc.review?.status ?? acc.status,
      group,
      author: sorted.find((message) => message.at === lastAgentAt)?.author ?? null,
      at,
      lastAgentAt,
      openQuestions: asks.length,
      threads: sorted.map((message) => message.thread),
      unread: group === 'review' ? unseenSince(newer(reviewAt, lastAgentAt)) : unseenSince(lastAgentAt),
      stopped: asks.flatMap((question) => (question.stopped === undefined || question.stopped === '' ? [] : [question.stopped])),
      holdsUp: asks.flatMap((question) => (question.holdsUp === undefined || question.holdsUp === '' ? [] : [question.holdsUp])),
    });
  }
  const order = new Map(INBOX_GROUPS.map((group, index) => [group.id, index] as const));
  rows.sort((a, b) => (order.get(a.group)! - order.get(b.group)!) || ((b.at ?? '') < (a.at ?? '') ? -1 : (b.at ?? '') > (a.at ?? '') ? 1 : 0));
  const skipped = [...messages.skipped, ...(reviews?.skipped ?? []).filter((skip) => !messages.skipped.some((other) => other.key === skip.key))];
  return { rows, skipped: filter === null ? skipped : skipped.filter((skip) => skip.key === filter) };
};

export * from './answer-draft.js';
