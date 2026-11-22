/**
 * The review bundle and the TASKS column's rows. A bundle is an ordered list of
 * task ids carried in `?review=` (spec R78); an entry is `<id>` (this project)
 * or `<key>:<id>` (a task of another project, as `tk review` prints across
 * projects). All list rules (queue, tally, next-to-review, working tasks, the
 * filtered list `[` / `]` walk) come from `@tasks/domain`: one implementation.
 * Rows use the qualified id `<key>:<id>` as their `id`, so tasks of different
 * projects never collide in those functions.
 */
import type { BoardIssue as Issue } from "@/lib/rpc";
import { reviewRows, reviewVerdictOf, type TasksFilter } from "@tasks/domain/review-record";

export interface TaskRef { readonly project: string; readonly id: string }

export const qualify = (ref: TaskRef): string => `${ref.project}:${ref.id}`;

/** `a,b` or `key:a,key2:b` to refs, defaulting unqualified ids to `current`; duplicates dropped; null when empty. */
export const parseBundle = (param: string | undefined, current: string): readonly TaskRef[] | null => {
  if (param === undefined) return null;
  const seen = new Set<string>();
  const refs: TaskRef[] = [];
  for (const raw of param.split(",")) {
    const entry = raw.trim();
    if (entry === "") continue;
    const colon = entry.indexOf(":");
    const ref: TaskRef = colon > 0 && colon < entry.length - 1 ? { project: entry.slice(0, colon), id: entry.slice(colon + 1) } : { project: current, id: entry };
    if (seen.has(qualify(ref))) continue;
    seen.add(qualify(ref));
    refs.push(ref);
  }
  return refs.length === 0 ? null : refs;
};

/** One TASKS-column row: the issue, the project it belongs to, and its qualified id (`id`, what the domain functions key on). */
export interface Row {
  readonly id: string;
  readonly status: string;
  readonly project: string;
  readonly taskId: string;
  readonly issue: Issue;
}

export const rowOf = (project: string, issue: Issue): Row => ({ id: qualify({ project, id: issue.id }), status: issue.status, project, taskId: issue.id, issue });

/** Blob attachments (R87's "evidence" test on the board row): attachments that carry an id. */
export const hasEvidence = (issue: Pick<Issue, "attachments">): boolean => issue.attachments.some((attachment) => typeof (attachment as { id?: unknown }).id === "string");

export interface TasksColumnModel {
  /** Bundle refs, or null without `?review=`. */
  readonly bundle: readonly TaskRef[] | null;
  /** True when the REVIEW list is shown (bundle present and filter on REVIEW). */
  readonly reviewing: boolean;
  /** The rows of the column, which `[` / `]` walk and approve advances through. */
  readonly shown: readonly Row[];
  /** Qualified ids of the bundle. */
  readonly inBundle: ReadonlySet<string>;
  readonly bundleRows: readonly Row[];
  readonly workingCount: number;
}

/**
 * `pool` is the current project's board rows plus the bundle members of other
 * projects. With a bundle and the filter on REVIEW the column shows the bundle
 * (plus the shown task); otherwise the working tasks of the shown task's project.
 */
export const tasksColumn = (pool: readonly Row[], bundle: readonly TaskRef[] | null, filter: TasksFilter, shown: TaskRef): TasksColumnModel => {
  const shownQ = qualify(shown);
  const own = pool.filter((row) => row.project === shown.project);
  const ids = bundle === null ? null : bundle.map(qualify);
  const list = reviewRows(ids === null || filter === "all" ? own : pool, ids, filter, shownQ);
  const inBundle = new Set(ids ?? []);
  return {
    bundle,
    reviewing: ids !== null && filter !== "all",
    shown: list,
    inBundle,
    bundleRows: pool.filter((row) => inBundle.has(row.id)).sort((a, b) => ids!.indexOf(a.id) - ids!.indexOf(b.id)),
    workingCount: reviewRows(own, null, "all", shownQ).length,
  };
};

/** "Approve moves to": the shown list narrowed to the bundle's tasks (plus the shown one); empty without a bundle (R92). */
export const verdictRows = (model: TasksColumnModel, shown: TaskRef): readonly Row[] =>
  model.bundle === null ? [] : model.shown.filter((row) => model.inBundle.has(row.id) || row.id === qualify(shown));

export { reviewVerdictOf };
