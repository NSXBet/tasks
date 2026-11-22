import type { ReactNode } from "react";
import { useTaskModal } from "@/features/modal/task-modal";
import { age } from "@/features/task/format";
import type { BoardIssue as Issue } from "@/lib/rpc";
import { useUi } from "@/store/ui";
import { Empty, ViewFrame } from "./parts";
import { blockerIds, isBlocked } from "./model";
import { useIssues } from "./use-issues";

const Panel = ({ glyph, color, title, count, children }: { readonly glyph?: string; readonly color?: string; readonly title: string; readonly count: string; readonly children: ReactNode }) => (
  <section className="flex flex-col rounded-md border border-border" aria-label={title}>
    <header className="flex items-center gap-2 border-b border-border px-3 py-2 text-sm font-medium">{glyph !== undefined ? <span style={{ color }}>{glyph}</span> : null}{title}<span className="ml-auto text-xs text-muted-foreground">{count}</span></header>
    {children}
  </section>
);

/** `/p/<key>/insights`: ready now (open and unblocked, by priority then recency), blocked, and health. */
export const InsightsPage = ({ project }: { readonly project: string }) => {
  const { board, all, visible: issues } = useIssues(project);
  const select = useUi((state) => state.select);
  const modal = useTaskModal();
  const open = (id: string): void => { select(project, id); modal.open(id); };
  const live = issues.filter((issue) => issue.status !== "closed");
  const ready = live.filter((issue) => !isBlocked(issue, all)).sort((a, b) => a.priority - b.priority || new Date(String(b.updatedAt)).getTime() - new Date(String(a.updatedAt)).getTime());
  const blocked = live.filter((issue) => isBlocked(issue, all));
  const pct = issues.length > 0 ? Math.round((issues.filter((issue) => issue.status === "closed").length / issues.length) * 100) : 0;
  const row = (issue: Issue, tail: ReactNode) => (
    <button key={issue.id} type="button" data-id={issue.id} className="irow flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent/50" onClick={() => open(issue.id)}>
      <span className="font-mono text-xs text-muted-foreground">{issue.id}</span><span>{issue.title}</span><span className="ml-auto text-xs">{tail}</span>
    </button>
  );
  const none = (text: string) => <div className="px-3 py-2 text-sm text-muted-foreground">{text}</div>;
  return (
    <ViewFrame project={project} filters>
      {board.isPending ? <Empty>loading…</Empty> : (
        <div className="grid max-w-3xl gap-4 p-4" data-testid="insights">
          <Panel glyph="⚡" color="#059669" title="Ready now" count={String(ready.length)}>
            {ready.length === 0 ? none("nothing ready — close blockers first") : ready.slice(0, 8).map((issue) => row(issue, <span className="text-muted-foreground">{age(String(issue.updatedAt))}</span>))}
          </Panel>
          <Panel glyph="⛔" color="#ef4444" title="Blocked" count={String(blocked.length)}>
            {blocked.length === 0 ? none("nothing blocked") : blocked.slice(0, 8).map((issue) => row(issue, <span className="text-red-500">⛔ {blockerIds(issue).length}</span>))}
          </Panel>
          <Panel title="Health" count={`${pct}% done`}>
            {none(`${live.length} open · ${issues.filter((issue) => issue.status === "in_progress").length} in progress · ${issues.filter((issue) => issue.status === "ready-to-review").length} in review · ${issues.length} total`)}
          </Panel>
        </div>
      )}
    </ViewFrame>
  );
};
