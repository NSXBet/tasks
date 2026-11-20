import { isBlobAttachment, type Issue } from "@tasks/domain";

/**
 * The review filter on the task view's TASKS column (spec R78–R82, R87, R92) —
 * pure list logic, no rendering. A review bundle is only an ordered id list
 * (`AppState.reviewFilter`); verdicts stay on each task as its status.
 */

/** Which list the TASKS column shows while a bundle is set: the bundle only, or every working task. */
export type TasksFilter = "review" | "all";

/** The main column's tabs (R83), in `tab` order; the view opens on the first. */
export type MainTab = "evidence" | "diff" | "comments";
export const MAIN_TABS: readonly MainTab[] = ["evidence", "diff", "comments"];

/** Statuses that are not working tasks. */
const PARKED = new Set(["closed", "archived", "deferred"]);

/**
 * Working tasks in board order: every issue whose status is not closed,
 * archived or deferred, plus the shown task (appended) when it was filtered.
 */
export const workingTasks = (issues: readonly Issue[], shownId: string | null): readonly Issue[] => {
  const working = issues.filter((issue) => !PARKED.has(issue.status));
  if (shownId === null || working.some((issue) => issue.id === shownId)) return working;
  const shown = issues.find((issue) => issue.id === shownId);
  return shown === undefined ? working : [...working, shown];
};

/** The bundle's tasks in the bundle's order; ids the board does not know are skipped. */
export const bundleTasks = (issues: readonly Issue[], bundle: readonly string[]): readonly Issue[] =>
  bundle.flatMap((id) => {
    const issue = issues.find((candidate) => candidate.id === id);
    return issue === undefined ? [] : [issue];
  });

/**
 * The TASKS column's rows — also the list `[` / `]` walk (R82) and approve
 * advances through (R92). No bundle, or the filter on `all`: the working
 * tasks. Filter on `review`: only the bundle's tasks, in the bundle's order
 * (whatever their status), plus the shown task (appended) when it is not one.
 */
export const filteredTasks = (issues: readonly Issue[], bundle: readonly string[] | null, filter: TasksFilter, shownId: string | null): readonly Issue[] => {
  if (bundle === null || filter === "all") return workingTasks(issues, shownId);
  const rows = bundleTasks(issues, bundle);
  if (shownId === null || rows.some((issue) => issue.id === shownId)) return rows;
  const shown = issues.find((issue) => issue.id === shownId);
  return shown === undefined ? rows : [...rows, shown];
};

export interface ReviewTally {
  readonly total: number;
  readonly approved: number;
  readonly rejected: number;
  /** Bundle tasks with no verdict yet. */
  readonly left: number;
}

/** approved / rejected / left over the bundle's tasks (R80). A verdict is the task's status. */
export const reviewTally = (issues: readonly Issue[], bundle: readonly string[]): ReviewTally => {
  const rows = bundleTasks(issues, bundle);
  const approved = rows.filter((issue) => issue.status === "approved").length;
  const rejected = rows.filter((issue) => issue.status === "rejected").length;
  return { total: rows.length, approved, rejected, left: rows.length - approved - rejected };
};

/** `✓ 1 · ✗ 0 · 2 left` — the tallies line shown while the review filter is on. */
export const tallyLine = (tally: ReviewTally): string => `✓ ${tally.approved} · ✗ ${tally.rejected} · ${tally.left} left`;

/** R87: a task with no evidence blob attached. */
export const lacksEvidence = (issue: Pick<Issue, "attachments">): boolean => !issue.attachments.some(isBlobAttachment);

/** The verdict mark of a row: `✓` approved, `✗` rejected, none otherwise. */
export const verdictMark = (status: string): "✓" | "✗" | null => (status === "approved" ? "✓" : status === "rejected" ? "✗" : null);

/** `[` / `]`: the previous / next task of the filtered list, wrapping; null when there is nowhere to go. */
export const stepTask = (tasks: readonly Issue[], shownId: string, delta: 1 | -1): string | null => {
  if (tasks.length < 2) return null;
  const at = Math.max(0, tasks.findIndex((candidate) => candidate.id === shownId));
  return tasks[(at + (delta === 1 ? 1 : tasks.length - 1)) % tasks.length]!.id;
};

/**
 * R92: where approve goes — the next task after `shownId` in the filtered
 * list (wrapping) that still waits for a verdict. Under the review filter
 * that is any task not yet approved, rejected or closed; otherwise a
 * ready-to-review task. Null when none is left: the view stays put.
 */
export const nextToReview = (tasks: readonly Issue[], shownId: string, underReviewFilter: boolean): string | null => {
  const at = tasks.findIndex((candidate) => candidate.id === shownId);
  const waits = (issue: Issue): boolean =>
    underReviewFilter ? issue.status !== "approved" && issue.status !== "rejected" && issue.status !== "closed" : issue.status === "ready-to-review";
  for (let step = 1; step < tasks.length + (at < 0 ? 1 : 0); step += 1) {
    const candidate = tasks[(Math.max(0, at) + step - (at < 0 ? 1 : 0)) % tasks.length]!;
    if (candidate.id !== shownId && waits(candidate)) return candidate.id;
  }
  return null;
};
