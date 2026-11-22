import { Link } from "@tanstack/react-router";
import type { BoardIssue as Issue } from "@/lib/rpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { diffHref, useArtifactViews } from "./diff-mount";
import { STATUS_DOT, changesetBase, metaString, reviewable } from "./format";
import type { RpcResult } from "@/lib/rpc";

type TaskView = RpcResult<"review.taskview">;

interface Props {
  readonly project: string;
  readonly issue: Issue;
  readonly view: TaskView | undefined;
}

/** `tasks › <id> › task`, the head, chips, open buttons and description (2.4 items 9-12). */
export const TaskHead = ({ project, issue, view }: Props) => {
  const worktree = metaString(issue.metadata, "worktree");
  const base = changesetBase(issue.metadata);
  const canReview = reviewable(issue);
  const openDiff = useArtifactViews((state) => state.openDiff);
  const label = view?.workspace.worktreeLabel ?? (worktree === null ? null : (worktree.includes("/.worktrees/") ? worktree.slice(worktree.lastIndexOf("/.worktrees/") + 1) : worktree));
  return (
    <div className="flex flex-col gap-2">
      <nav aria-label="breadcrumb" className="flex items-center gap-1 text-xs text-muted-foreground">
        <Link to="/p/$key/list" params={{ key: project }} className="hover:underline">tasks</Link>
        <span>›</span>
        <Link to="/p/$key/tasks/$id" params={{ key: project, id: issue.id }} className="font-mono hover:underline">{issue.id}</Link>
        <span>›</span>
        <span>task</span>
      </nav>
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-mono text-sm text-muted-foreground">{issue.id}</span>
        <h2 className="text-lg font-semibold">{issue.title}</h2>
        <Badge variant="outline" data-testid="status-chip"><span className={cn("size-2 rounded-full", STATUS_DOT[issue.status] ?? "bg-neutral-400")} />{issue.status}</Badge>
      </div>
      <div className="flex flex-wrap gap-2">
        {worktree !== null && label !== null ? <Badge className="font-mono" title={worktree}>worktree {label}</Badge> : null}
        {issue.branch !== null && base !== null ? <Badge className="font-mono">{issue.branch} → {base.slice(0, 7)}</Badge> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {canReview ? (
          <>
            <Button size="sm" onClick={() => openDiff(project, issue.id, null, null)}>◧ open diff</Button>
            <Button size="sm" variant="outline" asChild><a href={diffHref(project, issue.id)} title="the full review page">± review page</a></Button>
            {issue.status === "ready-to-review" ? <span className="text-xs text-muted-foreground">work already begun — opens the diff</span> : null}
          </>
        ) : (
          <Badge variant="secondary">no changes to review yet</Badge>
        )}
      </div>
      <p className={cn("whitespace-pre-wrap text-sm", issue.description === "" && "text-muted-foreground")}>{issue.description !== "" ? issue.description : "no description"}</p>
    </div>
  );
};
