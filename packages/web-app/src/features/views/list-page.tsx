import { TaskDoors } from "@/components/task-doors";
import { useTaskModal } from "@/features/modal/task-modal";
import { age } from "@/features/task/format";
import { useUi } from "@/store/ui";
import { Empty, StatusChip, ViewFrame } from "./parts";
import { rowGlyph } from "./model";
import { useIssues } from "./use-issues";

/** `/p/<key>/list`: one row per issue; a click selects and opens the task modal; the row carries the two door links. */
export const ListPage = ({ project }: { readonly project: string }) => {
  const { board, all, visible } = useIssues(project);
  const selected = useUi((state) => state.selected);
  const select = useUi((state) => state.select);
  const modal = useTaskModal();
  const open = (id: string): void => { select(project, id); modal.open(id); };
  return (
    <ViewFrame project={project} filters>
      {board.isPending ? <Empty>loading…</Empty> : board.isError ? <Empty>could not load the board: {board.error.message}</Empty> : visible.length === 0 ? <Empty>no issues match</Empty> : (
        <div className="flex flex-col" data-testid="list">
          {visible.map((issue) => (
            <div
              key={issue.id}
              role="button"
              tabIndex={0}
              data-id={issue.id}
              title={`tk review ${issue.id}`}
              className={`lrow flex items-center gap-3 border-b border-border px-4 py-2 text-sm hover:bg-accent/50 ${selected?.id === issue.id && selected.project === project ? "bg-accent" : ""} ${issue.status === "closed" ? "opacity-60" : ""}`}
              onClick={() => open(issue.id)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); open(issue.id); } }}
            >
              <span className="w-4 text-center">{rowGlyph(issue, all)}</span>
              <span className="font-mono text-xs text-muted-foreground">{issue.id}</span>
              <span className="min-w-0 flex-1 truncate">{issue.title}</span>
              <StatusChip issue={issue} />
              <span className="w-24 truncate text-xs text-muted-foreground">{issue.assignee ?? ""}</span>
              <span className="w-8 text-right text-xs text-muted-foreground">{age(String(issue.updatedAt))}</span>
              <TaskDoors project={project} issue={issue} />
            </div>
          ))}
        </div>
      )}
    </ViewFrame>
  );
};
