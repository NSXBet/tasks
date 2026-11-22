/**
 * The PR-shaped task record's pure pieces: the harness registry, the two
 * review doors, the agent line and the comments summary. Data, not code —
 * adding a harness type is one registry entry.
 */
import type { Issue } from './issue.js';

export interface HarnessEntry {
  readonly id: string;
  /** `first` = reference implementation; `planned` = recognised, not yet integrated. */
  readonly status: 'first' | 'planned';
  readonly note: string;
  /** Env var names whose non-empty presence identifies a session of this harness (read by `tk finish`). */
  readonly env: readonly string[];
}

export const HARNESS_REGISTRY: readonly HarnessEntry[] = [
  { id: 'omp', status: 'first', note: 'the reference harness; detected by PI_SESSION_ID', env: ['PI_SESSION_ID'] },
  { id: 'codex', status: 'planned', note: 'detected by CODEX_THREAD_ID', env: ['CODEX_THREAD_ID'] },
  { id: 'cursor', status: 'planned', note: 'detected by CURSOR_CONVERSATION_ID or CURSOR_AGENT', env: ['CURSOR_CONVERSATION_ID', 'CURSOR_AGENT'] },
];

/** Harness assumed when a finish recorded none (the first registry entry). */
export const DEFAULT_HARNESS = HARNESS_REGISTRY[0]!.id;

const envMatches = (entry: HarnessEntry, env: Readonly<Record<string, string | undefined>>): boolean =>
  entry.env.some((name) => typeof env[name] === 'string' && env[name] !== '');

/**
 * The harness this process runs in, from the env vars each registry entry lists.
 * A non-default entry (registry order) wins over the default, because the default
 * is also the fallback; nothing recognised → the default (first entry). Pure.
 */
export const detectHarness = (env: Readonly<Record<string, string | undefined>>, registry: readonly HarnessEntry[] = HARNESS_REGISTRY): string => {
  const [first, ...rest] = registry;
  if (first === undefined) return DEFAULT_HARNESS;
  const match = rest.find((entry) => envMatches(entry, env));
  return match?.id ?? first.id;
};

export const harnessEntry = (id: string, registry: readonly HarnessEntry[] = HARNESS_REGISTRY): HarnessEntry | null =>
  registry.find((entry) => entry.id === id) ?? null;

export interface AgentRecord {
  readonly harness: string;
  readonly session: string;
  readonly finishedAt: string | null;
}

const str = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** The agent that finished the task, from metadata written by `tk finish`; null when never finished. */
export const agentRecord = (issue: Pick<Issue, 'metadata'>): AgentRecord | null => {
  const session = str(issue.metadata['agent_session']);
  if (session === null) return null;
  return { harness: str(issue.metadata['agent_harness']) ?? DEFAULT_HARNESS, session, finishedAt: str(issue.metadata['finished_at']) };
};

/** `agent <harness> · session <id> finished <time>` (time = `YYYY-MM-DD HH:MM`); null when no agent record. */
export const agentLine = (issue: Pick<Issue, 'metadata'>): string | null => {
  const record = agentRecord(issue);
  if (record === null) return null;
  const time = record.finishedAt === null ? '' : ` finished ${record.finishedAt.slice(0, 16).replace('T', ' ')}`;
  return `agent ${record.harness} · session ${record.session}${time}`;
};

export interface ReviewDoors {
  readonly tui: string;
  readonly web: string;
}

/**
 * Default web base for the web review door. Mirrors `WEB_DEFAULT_PORT` (21579) in
 * `packages/surface/src/runtime.ts` — domain cannot import surface, so the value is
 * duplicated and a verification test pins the two equal.
 */
export const DEFAULT_WEB_BASE = 'http://localhost:21579';

/**
 * Query parameter carrying the workspace folder on every web link tk emits.
 * tk web is one shared server; opening `…?ws=<abs path>` repoints it at that
 * workspace before the page loads, so a link printed in workspace B never
 * opens against whatever workspace happens to be active. The server mirrors
 * the name in `packages/web/src/server.ts`.
 */
export const WORKSPACE_PARAM = 'ws';

/**
 * `<base><path>` plus `ws=<workspace>` when a workspace is given. The value is
 * percent-encoded except `/`, which RFC 3986 allows in a query, so the path
 * stays readable in a terminal. Composes with a query already on `path`.
 */
export const webLink = (webBase: string, path: string, workspace?: string): string => {
  const url = `${webBase.replace(/\/+$/, '')}${path}`;
  if (workspace === undefined || workspace === '') return url;
  return `${url}${url.includes('?') ? '&' : '?'}${WORKSPACE_PARAM}=${encodeURIComponent(workspace).replace(/%2F/gi, '/')}`;
};

/** The two doors into one review: the TUI command and the web URL (carrying `workspace` when given). */
export const reviewDoors = (id: string, webBase: string = DEFAULT_WEB_BASE, workspace?: string): ReviewDoors => ({
  tui: `tk review ${id}`,
  web: webLink(webBase, `/tasks/${id}`, workspace),
});

/**
 * Query parameter carrying a review bundle — an ordered, comma-separated list of
 * task ids — on a link. A bundle is not a stored entity: the list IS the bundle
 * (spec R78), and it rides as a filter on the TASKS column of the task view
 * (R79). The same name and encoding are used by the web URL
 * (`/tasks/<first>?review=a,b,c`) and the TUI deep link (`tk://task?review=a,b,c`).
 */
export const REVIEW_PARAM = 'review';

/** The ordered id list of a review bundle: trimmed, blanks dropped, duplicates removed keeping the first occurrence. */
export const reviewIds = (ids: readonly string[]): readonly string[] => {
  const seen = new Set<string>();
  for (const raw of ids) { const id = raw.trim(); if (id !== '') seen.add(id); }
  return [...seen];
};

/** `a,b,c` — the value of {@link REVIEW_PARAM}: ids percent-encoded one by one, joined by a literal comma. */
export const formatReviewParam = (ids: readonly string[]): string => reviewIds(ids).map((id) => encodeURIComponent(id)).join(',');

/**
 * Inverse of {@link formatReviewParam} for an already URL-decoded value (what
 * `URLSearchParams.get` returns); also accepts a still-encoded one. Null or
 * blank gives an empty list — "no review filter".
 */
export const parseReviewParam = (value: string | null | undefined): readonly string[] => {
  if (value === null || value === undefined) return [];
  return reviewIds(value.split(',').map((part) => { try { return decodeURIComponent(part); } catch { return part; } }));
};

/**
 * Web URL of a review of `ids`, in order: the task view of the first task, with
 * the whole list as `review=` when there is more than one (one id is exactly
 * the task's own web door — a list of one filters nothing). Carries `workspace`
 * like every web link tk emits. Null for an empty list.
 */
export const reviewLink = (ids: readonly string[], webBase: string = DEFAULT_WEB_BASE, workspace?: string): string | null => {
  const list = reviewIds(ids);
  const first = list[0];
  if (first === undefined) return null;
  const path = `/tasks/${first}`;
  return webLink(webBase, list.length === 1 ? path : `${path}?${REVIEW_PARAM}=${formatReviewParam(list)}`, workspace);
};

/** A task named by its project: registry `key` plus the project-local `id`. */
export interface ProjectTaskRef { readonly key: string; readonly id: string }

/** `<key>:<id>` — the qualified id (mirrors `formatQualifiedId` in `@tasks/surface`, which domain cannot import). */
export const qualifiedTaskId = (ref: ProjectTaskRef): string => `${ref.key}:${ref.id}`;

/**
 * Web URL of a review that may span projects: the new app's task route of the
 * first task, `/p/<key>/tasks/<id>`, with the whole ordered list as
 * `review=<key>:<id>,…` (colons stay literal; key and id are encoded one by
 * one). Carries no `ws` — the key names the workspace. Null for an empty list.
 * Known limit: the old single-project page drops other projects' entries; a
 * cross-project bundle works fully once Review lives in the new app.
 */
export const crossProjectReviewLink = (refs: readonly ProjectTaskRef[], webBase: string = DEFAULT_WEB_BASE): string | null => {
  const seen = new Set<string>();
  const list = refs.filter((ref) => { const q = qualifiedTaskId(ref); if (seen.has(q)) return false; seen.add(q); return true; });
  const first = list[0];
  if (first === undefined) return null;
  const param = list.map((ref) => `${encodeURIComponent(ref.key)}:${encodeURIComponent(ref.id)}`).join(',');
  const path = `/p/${encodeURIComponent(first.key)}/tasks/${encodeURIComponent(first.id)}`;
  return `${webBase.replace(/\/+$/, '')}${path}${list.length === 1 ? '' : `?${REVIEW_PARAM}=${param}`}`;
};

/**
 * TUI deep link for a review of `ids`: one id is the diff review as before
 * (`tk://diff/<id>`); several open the task view on the first id with the list
 * as its review filter (`tk://task?review=a,b,c`). Null for an empty list.
 */
export const reviewTarget = (ids: readonly string[]): string | null => {
  const list = reviewIds(ids);
  const first = list[0];
  if (first === undefined) return null;
  return list.length === 1 ? `tk://diff/${first}` : `tk://task?${REVIEW_PARAM}=${formatReviewParam(list)}`;
};

/** The handoff line `tk finish` prints (spec R75–R77): the ids to review, the runnable command, the web link, and the two as one markdown link. */
export interface Handoff {
  readonly ids: readonly string[];
  /** `tk review <id> [<id>…]` — the link text, so the line still works copied as plain text. */
  readonly command: string;
  /** Web review of the ids ({@link reviewLink}); tk web is assumed running (R93), so there is no plain fallback. */
  readonly web: string;
  /** The line an agent relays unchanged: `done, tasks to review → [tk review a b](<web>)`. */
  readonly markdown: string;
}

/** Lead-in of the handoff line, shared by the markdown and the terminal-hyperlink renderings. */
export const HANDOFF_LEAD = 'done, tasks to review → ';

/**
 * Ids `session` has in `ready-to-review`, in finish order (`finished_at`
 * ascending; ties by id) — R77's "cumulative per session". The session is the
 * `agent_session` `tk finish` stamps; a task later approved, rejected or
 * closed is no longer `ready-to-review` and drops out, as does one a different
 * session re-finished.
 */
export const sessionReviewIds = (issues: readonly Issue[], session: string): readonly string[] =>
  issues
    .filter((issue) => issue.status === 'ready-to-review' && issue.metadata['agent_session'] === session)
    .map((issue) => ({ id: issue.id as string, at: str(issue.metadata['finished_at']) ?? '' }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((entry) => entry.id);

/** {@link sessionReviewIds} across projects: refs in finish order (`finished_at`, then key, then id). */
export const sessionReviewRefs = (
  groups: readonly { readonly key: string; readonly issues: readonly Pick<Issue, 'id' | 'status' | 'metadata'>[] }[],
  session: string,
): readonly ProjectTaskRef[] =>
  groups
    .flatMap((group) => group.issues
      .filter((issue) => issue.status === 'ready-to-review' && issue.metadata['agent_session'] === session)
      .map((issue) => ({ key: group.key, id: issue.id as string, at: str(issue.metadata['finished_at']) ?? '' })))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(({ key, id }) => ({ key, id }));

/** The handoff for an ordered id list; null when the list is empty (nothing to review). */
export const handoffFor = (ids: readonly string[], webBase: string = DEFAULT_WEB_BASE, workspace?: string): Handoff | null => {
  const list = reviewIds(ids);
  const web = reviewLink(list, webBase, workspace);
  if (web === null) return null;
  const command = `tk review ${list.join(' ')}`;
  // Parentheses would end a markdown link target early; webLink percent-encodes the query, the path is ours.
  const target = web.replace(/\(/g, '%28').replace(/\)/g, '%29');
  return { ids: list, command, web, markdown: `${HANDOFF_LEAD}[${command}](${target})` };
};

/** Handoff for a list spanning projects: qualified ids in the command, the `/p/<key>/…` link as target. Null when empty. */
export const crossProjectHandoff = (refs: readonly ProjectTaskRef[], webBase: string = DEFAULT_WEB_BASE): Handoff | null => {
  const web = crossProjectReviewLink(refs, webBase);
  if (web === null) return null;
  const ids = reviewIds(refs.map(qualifiedTaskId));
  const command = `tk review ${ids.join(' ')}`;
  const target = web.replace(/\(/g, '%28').replace(/\)/g, '%29');
  return { ids, command, web, markdown: `${HANDOFF_LEAD}[${command}](${target})` };
};

/**
 * Where a bundle task stands in a review: `approved`, `rejected`, or still `left`.
 * Verdicts are per task and live in the task's status (spec R78). `closed` counts
 * as approved — closing is what follows an approval (`tk close` after the verdict),
 * so a bundle's tally does not fall back to "left" once its tasks are closed.
 */
export type ReviewVerdict = 'approved' | 'rejected' | 'left';

export const reviewVerdictOf = (status: string): ReviewVerdict =>
  status === 'approved' || status === 'closed' ? 'approved' : status === 'rejected' ? 'rejected' : 'left';

/**
 * The review filter's rows (spec R79, R80): the tasks of `ids`, in the list's
 * order, picked from `issues`. Ids naming no task are skipped; duplicates keep
 * their first place (as {@link reviewIds}).
 */
export const reviewQueue = <T extends { readonly id: string }>(ids: readonly string[], issues: readonly T[]): T[] => {
  const byId = new Map<string, T>();
  for (const issue of issues) if (!byId.has(issue.id)) byId.set(issue.id, issue);
  const rows: T[] = [];
  for (const id of reviewIds(ids)) { const issue = byId.get(id); if (issue !== undefined) rows.push(issue); }
  return rows;
};

export interface ReviewTally {
  readonly total: number;
  readonly approved: number;
  readonly rejected: number;
  readonly left: number;
}

/** approved / rejected / left over a review's rows — the tallies shown while the review filter is on (spec R80). */
export const reviewTally = (rows: readonly { readonly status: string }[]): ReviewTally => {
  let approved = 0;
  let rejected = 0;
  for (const row of rows) {
    const verdict = reviewVerdictOf(row.status);
    if (verdict === 'approved') approved += 1;
    else if (verdict === 'rejected') rejected += 1;
  }
  return { total: rows.length, approved, rejected, left: rows.length - approved - rejected };
};

/** `1 approved · 0 rejected · 2 left` — the tally line both surfaces print. */
export const reviewTallyLine = (tally: ReviewTally): string => `${tally.approved} approved · ${tally.rejected} rejected · ${tally.left} left`;

/**
 * Where "approve" lands next (spec R92): the first row after `currentId` that is
 * still left, wrapping to the top of `rows`; the current row itself never counts.
 * Null when nothing else is left, or when `currentId` is not in `rows`.
 */
export const nextToReview = <T extends { readonly id: string; readonly status: string }>(rows: readonly T[], currentId: string): T | null => {
  const at = rows.findIndex((row) => row.id === currentId);
  if (at < 0) return null;
  for (let step = 1; step < rows.length; step += 1) {
    const row = rows[(at + step) % rows.length]!;
    if (row.id !== currentId && reviewVerdictOf(row.status) === 'left') return row;
  }
  return null;
};

/** Statuses that are not working tasks: the TASKS column leaves them out. */
export const PARKED_STATUSES: ReadonlySet<string> = new Set(['closed', 'archived', 'deferred']);

/**
 * Working tasks in board order: every row whose status is not closed, archived
 * or deferred, plus the shown task (appended) when it was filtered out.
 */
export const workingTasks = <T extends { readonly id: string; readonly status: string }>(rows: readonly T[], shownId: string | null): readonly T[] => {
  const working = rows.filter((row) => !PARKED_STATUSES.has(row.status));
  if (shownId === null || working.some((row) => row.id === shownId)) return working;
  const shown = rows.find((row) => row.id === shownId);
  return shown === undefined ? working : [...working, shown];
};

/** Which list the TASKS column shows while a bundle is set: the bundle only, or every working task. */
export type TasksFilter = 'review' | 'all';

/**
 * The TASKS column's rows, also the list `[` / `]` walk (R82) and approve
 * advances through (R92). No bundle, or the filter on `all`: the working tasks.
 * Filter on `review`: the bundle's tasks in the bundle's order ({@link reviewQueue}),
 * whatever their status, plus the shown task (appended) when it is not one.
 */
export const reviewRows = <T extends { readonly id: string; readonly status: string }>(rows: readonly T[], bundle: readonly string[] | null, filter: TasksFilter, shownId: string | null): readonly T[] => {
  if (bundle === null || filter === 'all') return workingTasks(rows, shownId);
  const queue = reviewQueue(bundle, rows);
  if (shownId === null || queue.some((row) => row.id === shownId)) return queue;
  const shown = rows.find((row) => row.id === shownId);
  return shown === undefined ? queue : [...queue, shown];
};

/** `[` / `]`: the id before / after `shownId` in `rows`, wrapping; null when there is nowhere to go. */
export const stepTask = (rows: readonly { readonly id: string }[], shownId: string, delta: 1 | -1): string | null => {
  if (rows.length < 2) return null;
  const at = Math.max(0, rows.findIndex((row) => row.id === shownId));
  return rows[(at + (delta === 1 ? 1 : rows.length - 1)) % rows.length]!.id;
};

export interface CommentSummary {
  readonly total: number;
  /** open + sent: still needs an answer. */
  readonly open: number;
  readonly resolved: number;
  /** Dismissed comments settle without counting as resolved. */
  readonly dismissed: number;
  /** At least one thread and none open/sent. */
  readonly allResolved: boolean;
}

const THREAD_STATUSES = ['open', 'sent', 'resolved', 'dismissed'] as const;
type ThreadStatus = (typeof THREAD_STATUSES)[number];

/** Stored `status` when valid; legacy `resolved: true` reads as resolved; else open. */
const threadStatus = (thread: Record<string, unknown>): ThreadStatus => {
  const status = thread['status'];
  if (typeof status === 'string' && (THREAD_STATUSES as readonly string[]).includes(status)) return status as ThreadStatus;
  return thread['resolved'] === true ? 'resolved' : 'open';
};

/**
 * Comment counts plus review-thread resolve state, read tolerantly from `metadata.reviewThreads`.
 * open + sent = open; dismissed settles; allResolved = at least one thread and none open/sent.
 * Absent registry counts 0/0 and is not all-resolved.
 */
export const commentSummary = (issue: Pick<Issue, 'comments' | 'commentCount' | 'metadata'>): CommentSummary => {
  const raw = issue.metadata['reviewThreads'];
  let open = 0;
  let resolved = 0;
  let dismissed = 0;
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray((raw as Record<string, unknown>)['threads'])) {
    for (const thread of (raw as { threads: unknown[] }).threads) {
      if (thread === null || typeof thread !== 'object' || Array.isArray(thread)) continue;
      // Task messages share the registry (`kind: "message"`); they are not review comments.
      if ((thread as Record<string, unknown>)['kind'] === 'message') continue;
      const status = threadStatus(thread as Record<string, unknown>);
      if (status === 'resolved') resolved += 1;
      else if (status === 'dismissed') dismissed += 1;
      else open += 1;
    }
  }
  const counted = open + resolved + dismissed;
  return { total: Math.max(issue.commentCount, issue.comments.length), open, resolved, dismissed, allResolved: counted > 0 && open === 0 };
};

export const commentsLine = (summary: CommentSummary): string =>
  summary.allResolved
    ? `comments ${summary.total} · All resolved · ${summary.resolved} ✓`
    : `comments ${summary.total} · ${summary.open} open ${summary.resolved} ✓`;
