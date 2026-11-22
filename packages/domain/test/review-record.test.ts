import { describe, expect, it } from 'vitest';
import { handoffFor, sessionReviewIds, DEFAULT_WEB_BASE, HARNESS_REGISTRY, agentLine, commentSummary, commentsLine, detectHarness, harnessEntry, reviewDoors, webLink, WORKSPACE_PARAM, REVIEW_PARAM, reviewIds, formatReviewParam, parseReviewParam, reviewLink, reviewTarget ,  DEFAULT_WEB_BASE, reviewTarget, reviewVerdictOf, reviewQueue, reviewTally, reviewTallyLine, nextToReview, workingTasks, reviewRows, stepTask } from '../src/index.js';

describe('review record', () => {
  it('registry is data with omp first, codex and cursor present', () => {
    expect(HARNESS_REGISTRY.map((entry) => entry.id)).toEqual(['omp', 'codex', 'cursor']);
    expect(harnessEntry('omp')?.status).toBe('first');
    expect(harnessEntry('nope')).toBeNull();
  });
  it('agent line renders from metadata, defaulting to the first harness', () => {
    expect(agentLine({ metadata: {} })).toBeNull();
    expect(agentLine({ metadata: { agent_session: 's1', finished_at: '2026-11-10T09:30:12.000Z' } })).toBe('agent omp · session s1 finished 2026-11-10 09:30');
    expect(agentLine({ metadata: { agent_session: 's2', agent_harness: 'codex', finished_at: '2026-11-10T09:30:12.000Z' } })).toBe('agent codex · session s2 finished 2026-11-10 09:30');
  });
  it('doors are the tui command and the web url', () => {
    expect(reviewDoors('tk-1', 'http://x:1/')).toEqual({ tui: 'tk review tk-1', web: 'http://x:1/tasks/tk-1' });
  });
  it('the web door carries the workspace folder as ?ws= and composes with an existing query', () => {
    expect(reviewDoors('tk-1', 'http://x:1', '/w/a b')).toEqual({ tui: 'tk review tk-1', web: 'http://x:1/tasks/tk-1?ws=/w/a%20b' });
    expect(webLink('http://x:1', '/tasks/tk-1/diff?file=a.ts', '/w')).toBe('http://x:1/tasks/tk-1/diff?file=a.ts&ws=/w');
    expect(WORKSPACE_PARAM).toBe('ws');
  });
  it('a review bundle is an ordered id list: de-duplicated keeping order, blanks dropped', () => {
    expect(reviewIds(['tk-2', 'tk-1', 'tk-2', ' ', 'tk-3 ', 'tk-1'])).toEqual(['tk-2', 'tk-1', 'tk-3']);
    expect(reviewIds([])).toEqual([]);
  });
  it('the review parameter round-trips: comma-joined, each id percent-encoded', () => {
    expect(REVIEW_PARAM).toBe('review');
    expect(formatReviewParam(['tk-1', 'tk-2', 'tk-1'])).toBe('tk-1,tk-2');
    expect(formatReviewParam(['a b', 'c,d'])).toBe('a%20b,c%2Cd');
    expect(parseReviewParam('tk-1,tk-2,,tk-1')).toEqual(['tk-1', 'tk-2']);
    expect(parseReviewParam(formatReviewParam(['a b', 'c,d']))).toEqual(['a b', 'c,d']);
    expect(parseReviewParam('%zz,tk-1')).toEqual(['%zz', 'tk-1']);
    expect(parseReviewParam(null)).toEqual([]);
    expect(parseReviewParam(undefined)).toEqual([]);
    expect(parseReviewParam('')).toEqual([]);
    // What a browser hands the page: URLSearchParams decodes, the list survives.
    const url = new URL(reviewLink(['tk-1', 'tk-2', 'tk-3'], 'http://x:1', '/w/a b')!);
    expect(parseReviewParam(url.searchParams.get(REVIEW_PARAM))).toEqual(['tk-1', 'tk-2', 'tk-3']);
    expect(url.searchParams.get(WORKSPACE_PARAM)).toBe('/w/a b');
  });
  it('the review link is the first task\'s view with the list as ?review=, then the workspace', () => {
    expect(reviewLink(['tk-1', 'tk-2', 'tk-3'], 'http://x:1/', '/w')).toBe('http://x:1/tasks/tk-1?review=tk-1,tk-2,tk-3&ws=/w');
    expect(reviewLink(['tk-2', 'tk-1', 'tk-2'], 'http://x:1')).toBe('http://x:1/tasks/tk-2?review=tk-2,tk-1');
    expect(reviewLink(['tk-1', 'tk-2'])).toBe('http://localhost:21579/tasks/tk-1?review=tk-1,tk-2');
  });
  it('a review of one task is exactly that task\'s web door; an empty one has no link', () => {
    expect(reviewLink(['tk-1'], 'http://x:1', '/w')).toBe(reviewDoors('tk-1', 'http://x:1', '/w').web);
    expect(reviewLink(['tk-1', 'tk-1'], 'http://x:1')).toBe('http://x:1/tasks/tk-1');
    expect(reviewLink([], 'http://x:1', '/w')).toBeNull();
  });
  it('the TUI target is the diff review for one id and the filtered task view for several', () => {
    expect(reviewTarget(['tk-1'])).toBe('tk://diff/tk-1');
    expect(reviewTarget(['tk-1', 'tk-2', 'tk-1'])).toBe('tk://task?review=tk-1,tk-2');
    expect(reviewTarget([])).toBeNull();
  });
  it('default web base is the real web server port (WEB_DEFAULT_PORT 21579)', () => {
    expect(DEFAULT_WEB_BASE).toBe('http://localhost:21579');
    expect(reviewDoors('tk-1').web).toBe('http://localhost:21579/tasks/tk-1');
  });
  it('detects the harness from session env vars listed on registry entries', () => {
    expect(detectHarness({ CODEX_THREAD_ID: 't1' })).toBe('codex');
    expect(detectHarness({ CURSOR_CONVERSATION_ID: 'c1' })).toBe('cursor');
    expect(detectHarness({ CURSOR_AGENT: '1' })).toBe('cursor');
    expect(detectHarness({ PI_SESSION_ID: 'p1' })).toBe('omp');
    expect(detectHarness({})).toBe('omp');
    expect(detectHarness({ CODEX_THREAD_ID: '', CURSOR_AGENT: '' })).toBe('omp');
  });
  it('a non-default harness beats the default in nested shells', () => {
    expect(detectHarness({ PI_SESSION_ID: 'p', CODEX_THREAD_ID: 't' })).toBe('codex');
  });
  it('detection is registry data: a new entry is detected with no code change', () => {
    const registry = [...HARNESS_REGISTRY, { id: 'zed', status: 'planned' as const, note: 'x', env: ['ZED_SESSION'] }];
    expect(detectHarness({ ZED_SESSION: 'z' }, registry)).toBe('zed');
  });
  it('comments summary reads thread state and degrades without it', () => {
    expect(commentsLine(commentSummary({ comments: [], commentCount: 0, metadata: {} }))).toBe('comments 0 · 0 open 0 ✓');
    const metadata = { reviewThreads: { version: 1, threads: [{ resolved: true }, { resolved: false }, { resolved: false }] } };
    expect(commentsLine(commentSummary({ comments: [], commentCount: 5, metadata }))).toBe('comments 5 · 2 open 1 ✓');
    expect(commentSummary({ comments: [], commentCount: 0, metadata: {} }).allResolved).toBe(false);
  });
  it('comments summary uses stored status: open+sent open, dismissed settles', () => {
    const threads = [{ status: 'open' }, { status: 'sent' }, { status: 'resolved' }, { status: 'dismissed' }, { resolved: true }];
    const summary = commentSummary({ comments: [], commentCount: 5, metadata: { reviewThreads: { version: 1, threads } } });
    expect(summary).toMatchObject({ open: 2, resolved: 2, dismissed: 1, allResolved: false });
  });
  it('comments line reads All resolved when nothing is open or sent', () => {
    const metadata = { reviewThreads: { version: 1, threads: [{ status: 'resolved' }, { status: 'dismissed' }] } };
    const summary = commentSummary({ comments: [], commentCount: 2, metadata });
    expect(summary.allResolved).toBe(true);
    expect(commentsLine(summary)).toBe('comments 2 · All resolved · 1 ✓');
  });
  it('the handoff is the command as a markdown link to the web review; null for nothing to review', () => {
    expect(handoffFor([])).toBeNull();
    expect(handoffFor(['tk-1'], 'http://x:1', '/w')).toEqual({ ids: ['tk-1'], command: 'tk review tk-1', web: 'http://x:1/tasks/tk-1?ws=/w', markdown: 'done, tasks to review → [tk review tk-1](http://x:1/tasks/tk-1?ws=/w)' });
    const many = handoffFor(['tk-2', 'tk-1', 'tk-2'], 'http://x:1', '/w/a (b)');
    expect(many?.command).toBe('tk review tk-2 tk-1');
    expect(many?.web).toBe('http://x:1/tasks/tk-2?review=tk-2,tk-1&ws=/w/a%20(b)');
    // parentheses would close the markdown link target early
    expect(many?.markdown).toBe('done, tasks to review → [tk review tk-2 tk-1](http://x:1/tasks/tk-2?review=tk-2,tk-1&ws=/w/a%20%28b%29)');
  });
  it("a session's review ids: its ready-to-review tasks in finish order, nobody else's, nothing decided", () => {
    const task = (id: string, status: string, session: string | null, at: string) => ({ id, status, metadata: session === null ? {} : { agent_session: session, finished_at: at } }) as never;
    const issues = [
      task('tk-c', 'ready-to-review', 's1', '2026-11-18T10:03:00.000Z'),
      task('tk-a', 'ready-to-review', 's1', '2026-11-18T10:01:00.000Z'),
      task('tk-x', 'ready-to-review', 's2', '2026-11-18T10:00:00.000Z'),
      task('tk-b', 'approved', 's1', '2026-11-18T10:02:00.000Z'),
      task('tk-d', 'closed', 's1', '2026-11-18T09:00:00.000Z'),
      task('tk-e', 'ready-to-review', null, ''),
    ];
    expect(sessionReviewIds(issues, 's1')).toEqual(['tk-a', 'tk-c']);
    expect(sessionReviewIds(issues, 's2')).toEqual(['tk-x']);
    expect(sessionReviewIds(issues, 'nobody')).toEqual([]);
  });
});

describe('review filter (R79–R82, R92)', () => {
  const issues = [
    { id: 'a', status: 'approved' },
    { id: 'x', status: 'open' },
    { id: 'b', status: 'ready-to-review' },
    { id: 'c', status: 'ready-to-review' },
    { id: 'd', status: 'rejected' },
    { id: 'e', status: 'closed' },
  ];
  it('a verdict is the task status: approved and closed settle as approved, rejected as rejected, the rest is left', () => {
    expect(reviewVerdictOf('approved')).toBe('approved');
    expect(reviewVerdictOf('closed')).toBe('approved');
    expect(reviewVerdictOf('rejected')).toBe('rejected');
    for (const status of ['ready-to-review', 'open', 'in_progress', 'archived', '']) expect(reviewVerdictOf(status)).toBe('left');
  });
  it('the queue is the bundle in the list order: unknown ids skipped, duplicates and blanks dropped', () => {
    expect(reviewQueue(['c', 'a', 'nope', ' b ', 'c', ''], issues).map((row) => row.id)).toEqual(['c', 'a', 'b']);
    expect(reviewQueue([], issues)).toEqual([]);
    expect(reviewQueue(['a'], [])).toEqual([]);
  });
  it('tallies count approved / rejected / left and print as one line', () => {
    const tally = reviewTally(reviewQueue(['a', 'b', 'c', 'd', 'e'], issues));
    expect(tally).toEqual({ total: 5, approved: 2, rejected: 1, left: 2 });
    expect(reviewTallyLine(tally)).toBe('2 approved · 1 rejected · 2 left');
    expect(reviewTallyLine(reviewTally([]))).toBe('0 approved · 0 rejected · 0 left');
  });
  it('approve lands on the next row still left, wrapping, never on the current row', () => {
    const rows = reviewQueue(['a', 'b', 'c', 'd'], issues);
    expect(nextToReview(rows, 'b')?.id).toBe('c');
    expect(nextToReview(rows, 'c')?.id).toBe('b');
    expect(nextToReview(rows, 'a')?.id).toBe('b');
    expect(nextToReview(reviewQueue(['a', 'b', 'd'], issues), 'b')).toBeNull();
    expect(nextToReview(rows, 'nope')).toBeNull();
    expect(nextToReview([], 'a')).toBeNull();
  });
});

describe('review rows (the TASKS column list)', () => {
  const rows = ['open', 'in_progress', 'approved', 'closed', 'archived', 'deferred'].map((status, i) => ({ id: `t-${i}`, status }));
  it('working tasks drop closed, archived and deferred but keep the shown one', () => {
    expect(workingTasks(rows, null).map((r) => r.id)).toEqual(['t-0', 't-1', 't-2']);
    expect(workingTasks(rows, 't-4').map((r) => r.id)).toEqual(['t-0', 't-1', 't-2', 't-4']);
    expect(workingTasks(rows, 'nope').map((r) => r.id)).toEqual(['t-0', 't-1', 't-2']);
  });
  it('the review filter keeps the bundle order and any status; all falls back to working tasks', () => {
    expect(reviewRows(rows, ['t-3', 't-0', 'x'], 'review', 't-3').map((r) => r.id)).toEqual(['t-3', 't-0']);
    expect(reviewRows(rows, ['t-3', 't-0'], 'review', 't-1').map((r) => r.id)).toEqual(['t-3', 't-0', 't-1']);
    expect(reviewRows(rows, ['t-3'], 'all', 't-3').map((r) => r.id)).toEqual(['t-0', 't-1', 't-2', 't-3']);
    expect(reviewRows(rows, null, 'review', null)).toEqual(workingTasks(rows, null));
  });
  it('stepTask wraps and has nowhere to go with fewer than two rows', () => {
    expect(stepTask(rows, 't-0', -1)).toBe('t-5');
    expect(stepTask(rows, 't-5', 1)).toBe('t-0');
    expect(stepTask(rows.slice(0, 1), 't-0', 1)).toBeNull();
  });
});
