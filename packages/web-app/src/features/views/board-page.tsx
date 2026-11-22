import { useQueryClient } from "@tanstack/react-query";
import { useState, type DragEvent } from "react";
import { TaskDoors } from "@/components/task-doors";
import { Button } from "@/components/ui/button";
import { useTaskModal } from "@/features/modal/task-modal";
import { age } from "@/features/task/format";
import { rpcKey } from "@/lib/queries";
import { rpc, type BoardIssue as Issue, type RpcResult } from "@/lib/rpc";
import { toast } from "@/store/toast";
import { useUi } from "@/store/ui";
import { useViews } from "@/store/views";
import { Empty, PriorityChip, ViewFrame } from "./parts";
import { COLUMNS, STATUS_COLOR, STATUS_NAME, blockerIds, isBlocked } from "./model";
import { useIssues } from "./use-issues";

/** Moves a card: the board cache is edited first and put back when the write fails (the legacy page's optimistic move). */
export const useMoveIssue = (project: string) => {
  const client = useQueryClient();
  return async (id: string, status: string): Promise<void> => {
    const key = rpcKey(project, "board.get", {});
    const before = client.getQueryData<RpcResult<"board.get">>(key);
    const issue = before?.issues.find((candidate) => candidate.id === id);
    if (before === undefined || issue === undefined || issue.status === status) return;
    client.setQueryData<RpcResult<"board.get">>(key, { ...before, issues: before.issues.map((candidate) => (candidate.id === id ? { ...candidate, status } : candidate)) });
    try {
      await rpc("issue.update", { id, status }, { project });
      toast(`${id} → ${STATUS_NAME[status] ?? status}`);
    } catch (cause) {
      client.setQueryData(key, before);
      toast(cause instanceof Error ? cause.message : "update failed", true);
    }
    void client.invalidateQueries({ queryKey: ["rpc", project] });
  };
};

const Card = ({ project, issue, all, onOpen, selected }: { readonly project: string; readonly issue: Issue; readonly all: readonly Issue[]; readonly onOpen: (id: string) => void; readonly selected: boolean }) => {
  const blocked = isBlocked(issue, all);
  const blockers = blockerIds(issue);
  return (
    <article
      draggable
      data-id={issue.id}
      className={`card cursor-pointer rounded-md border bg-background p-2 text-sm shadow-xs ${selected ? "border-ring" : "border-border"} ${blocked ? "border-l-4 border-l-red-500" : ""} ${issue.status === "closed" ? "opacity-60" : ""}`}
      onClick={() => onOpen(issue.id)}
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", issue.id); e.dataTransfer.effectAllowed = "move"; }}
    >
      <div className="flex items-center gap-2"><span className="font-mono text-xs text-muted-foreground">{issue.id}</span><PriorityChip issue={issue} /><span className="ml-auto text-xs text-muted-foreground">{age(String(issue.updatedAt))}</span></div>
      <div className="my-1">{issue.title}</div>
      <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
        {issue.assignee ? <span className="who">{issue.assignee}</span> : null}
        {issue.labels.slice(0, 2).map((label) => <span key={label} className="rounded border border-border px-1">{label}</span>)}
        {issue.labels.length > 2 ? <span className="rounded border border-border px-1">+{issue.labels.length - 2}</span> : null}
        {blocked ? (
          <button type="button" className="flag text-red-500" title="click to open the blocker" onClick={(e) => { e.stopPropagation(); onOpen(blockers[0]!); }}>⚠ {blockers.length} blocker{blockers.length === 1 ? "" : "s"}</button>
        ) : null}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs text-muted-foreground" title={`tk review ${issue.id}`}>tk review {issue.id}<TaskDoors project={project} issue={issue} /></div>
    </article>
  );
};

/** `/p/<key>/board`: status columns; drag a card to another column to change its status; `+` makes a new issue in a column. */
export const BoardPage = ({ project }: { readonly project: string }) => {
  const { board, all, visible } = useIssues(project);
  const selected = useUi((state) => state.selected);
  const select = useUi((state) => state.select);
  const openNew = useViews((state) => state.openNew);
  const modal = useTaskModal();
  const move = useMoveIssue(project);
  const [over, setOver] = useState<string | null>(null);
  const open = (id: string): void => { select(project, id); modal.open(id); };
  const parked = visible.filter((issue) => !COLUMNS.includes(issue.status));
  const columns = [...COLUMNS.map((key) => ({ key, cards: visible.filter((issue) => issue.status === key) })), ...(parked.length > 0 ? [{ key: "parked", cards: parked }] : [])];
  const drop = (event: DragEvent, column: string): void => { event.preventDefault(); setOver(null); void move(event.dataTransfer.getData("text/plain"), column); };
  return (
    <ViewFrame project={project} filters>
      {board.isPending ? <Empty>loading…</Empty> : board.isError ? <Empty>could not load the board: {board.error.message}</Empty> : (
        <div className="grid h-full min-w-[900px] grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3 p-4" data-testid="board">
          {columns.map((column) => (
            <section
              key={column.key}
              data-col={column.key}
              className={`col flex min-h-40 flex-col gap-2 rounded-md border bg-muted/40 p-2 ${over === column.key ? "border-ring" : "border-border"}`}
              onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; setOver(column.key); }}
              onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); }}
              onDrop={(e) => drop(e, column.key)}
            >
              <header className="flex items-center gap-2 text-sm font-medium">
                <span className="size-2 rounded-full" style={{ background: STATUS_COLOR[column.key] ?? "#a3a3a3" }} />
                {STATUS_NAME[column.key] ?? column.key}<span className="text-xs text-muted-foreground">{column.cards.length}</span>
                {column.key !== "closed" ? <Button size="sm" variant="ghost" className="ml-auto h-6 px-2" data-add={column.key} title={`new issue in ${STATUS_NAME[column.key] ?? column.key}`} onClick={() => openNew(column.key)}>+</Button> : null}
              </header>
              {column.cards.length === 0 ? <div className="p-2 text-xs text-muted-foreground">drop here</div> : column.cards.map((issue) => (
                <Card key={issue.id} project={project} issue={issue} all={all} onOpen={open} selected={selected?.id === issue.id && selected.project === project} />
              ))}
            </section>
          ))}
        </div>
      )}
    </ViewFrame>
  );
};
