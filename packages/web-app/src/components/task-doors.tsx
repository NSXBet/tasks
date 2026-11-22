import { Link } from "@tanstack/react-router";
import type { BoardIssue as Issue } from "@/lib/rpc";
import { reviewable } from "@/features/task/format";
import { currentBundle } from "@/lib/project";

/**
 * The row door links (inventory 2.1 item 10): `❐ task` opens the task view, `± review` the full review
 * page, dimmed (.45) when the task has no branch and base yet (the title says why).
 */
export const TaskDoors = ({ project, issue }: { readonly project: string; readonly issue: Pick<Issue, "id" | "branch" | "metadata"> }) => {
  const can = reviewable(issue);
  const search = { review: currentBundle() };
  return (
    <span className="inline-flex items-center gap-2 text-xs" data-testid="task-doors">
      <Link to="/p/$key/tasks/$id" params={{ key: project, id: issue.id }} search={search} className="rounded border border-border px-2 py-0.5 hover:bg-accent" title="open the task view" onClick={(e) => e.stopPropagation()}>❐ task</Link>
      <Link
        to="/p/$key/tasks/$id/diff"
        params={{ key: project, id: issue.id }}
        search={search}
        className={`rounded border border-border px-2 py-0.5 hover:bg-accent${can ? "" : " off"}`}
        style={can ? undefined : { opacity: 0.45 }}
        title={can ? "open the review page" : `no changes to review yet — needs a branch and a base (tk work ${issue.id})`}
        onClick={(e) => e.stopPropagation()}
      >± review</Link>
    </span>
  );
};
