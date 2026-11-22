import { Link } from "@tanstack/react-router";
import { reviewTally, reviewVerdictOf } from "@tasks/domain/review-record";
import { cn } from "@/lib/utils";
import { hasEvidence, qualify, type Row, type TaskRef, type TasksColumnModel } from "./bundle";
import { STATUS_DOT } from "./format";
import type { TaskSearch } from "./search";

interface Props {
  readonly model: TasksColumnModel;
  readonly shown: TaskRef;
  readonly search: TaskSearch;
  readonly onMode: (mode: "review" | "all") => void;
}

/** TASKS column (2.4 items 1-6): rows, REVIEW/ALL toggle, tally, marks, footer. */
export const TasksColumn = ({ model, shown, search, onMode }: Props) => {
  const shownQ = qualify(shown);
  const { bundle, reviewing } = model;
  const tally = reviewTally(model.bundleRows);
  return (
    <nav aria-label="tasks" className="flex min-h-0 flex-col gap-1 border-r border-border p-2 text-sm">
      <div className="flex items-center justify-between gap-2 px-1 text-xs font-semibold tracking-wide text-muted-foreground">
        TASKS
        {bundle !== null ? (
          <span role="group" aria-label="tasks filter" className="flex gap-1">
            <FilterPill active={reviewing} onClick={() => onMode("review")} title="only the review bundle's tasks, in the link's order">REVIEW · {bundle.length}</FilterPill>
            <FilterPill active={!reviewing} onClick={() => onMode("all")} title="every working task; the bundle's stay marked ◆">ALL · {model.workingCount}</FilterPill>
          </span>
        ) : null}
      </div>
      {bundle !== null && reviewing ? (
        <div id="ttTally" className="px-1 text-xs" data-testid="tally">
          <span className="text-emerald-600 dark:text-emerald-400">{tally.approved} approved</span> · <span className="text-red-600 dark:text-red-400">{tally.rejected} rejected</span> · <span>{tally.left} left</span>
        </div>
      ) : null}
      <ul className="flex flex-col gap-0.5">
        {model.shown.map((row) => (
          <li key={row.id}>
            <TaskRow row={row} on={row.id === shownQ} inBundle={model.inBundle.has(row.id)} search={search} />
          </li>
        ))}
      </ul>
      <div className="mt-2 px-1 text-xs text-muted-foreground">[ ] switch task{bundle !== null ? " · approve → next" : ""}</div>
    </nav>
  );
};

const FilterPill = ({ active, onClick, title, children }: { readonly active: boolean; readonly onClick: () => void; readonly title: string; readonly children: React.ReactNode }) => (
  <button type="button" aria-pressed={active} title={title} onClick={onClick} className={cn("rounded-md border px-1.5 py-0.5 text-[11px]", active ? "border-primary bg-primary/15 text-foreground" : "border-border text-muted-foreground hover:text-foreground")}>
    {children}
  </button>
);

const TaskRow = ({ row, on, inBundle, search }: { readonly row: Row; readonly on: boolean; readonly inBundle: boolean; readonly search: TaskSearch }) => {
  let mark: React.ReactNode = null;
  if (inBundle) {
    // ◆ in the bundle · ⚠ no evidence · ✓ / ✕ the verdict (approved = approved or closed)
    const verdict = reviewVerdictOf(row.status);
    const bare = !hasEvidence(row.issue);
    const what = ["in the bundle", verdict === "left" ? "" : verdict, bare ? "no evidence" : ""].filter((part) => part !== "").join(" · ");
    mark = (
      <span className={cn("ml-auto shrink-0 text-xs", verdict === "approved" ? "text-emerald-600 dark:text-emerald-400" : verdict === "rejected" ? "text-red-600 dark:text-red-400" : "text-muted-foreground")} title={what} data-testid="mark">
        ◆{bare ? <span className="text-amber-500"> ⚠</span> : null}
        {verdict === "approved" ? " ✓" : verdict === "rejected" ? " ✕" : ""}
      </span>
    );
  }
  return (
    <Link
      to="/p/$key/tasks/$id"
      params={{ key: row.project, id: row.taskId }}
      search={{ review: search.review }}
      aria-current={on ? "page" : undefined}
      title={row.taskId}
      data-task={row.taskId}
      className={cn("flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent", on && "bg-accent font-medium")}
    >
      <span className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[row.status] ?? "bg-neutral-400")} />
      <span className="min-w-0 truncate">{row.issue.title}</span>
      {mark}
    </Link>
  );
};
