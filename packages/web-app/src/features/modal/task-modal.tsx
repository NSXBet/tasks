/**
 * The task modal (inventory 2.8): `?task=<id>` over the current view. Attachments, the doors, the comments
 * line, the issue comments (`evidence:` references rendered), a comment box (`issue.comment`), and editable
 * status, priority, title and description (`issue.update`). Opening pushes a history entry marked `modal`;
 * closing pops it, or drops the param in place when the page was entered with it.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { TaskDoors } from "@/components/task-doors";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Doors } from "@/features/task/doors";
import { age, blobUrl, isImage } from "@/features/task/format";
import { useCurrentProject } from "@/lib/session";
import { useRpcQuery } from "@/lib/queries";
import { rpc, type BoardIssue as Issue } from "@/lib/rpc";
import { CommentBody } from "@/review/comment-body";
import { useOverlays } from "@/review/overlays";
import { toast } from "@/store/toast";
import { commentSummary, commentsLine } from "@tasks/domain/review-record";

const STATUSES: readonly (readonly [string, string])[] = [["open", "open"], ["in_progress", "in progress"], ["ready-to-review", "ready to review"], ["closed", "closed"]];
const P_COLOR = ["#ef4444", "#f59e0b", "#3b82f6", "#a3a3a3"];

/** Opens and closes the modal through the address (`?task=<id>`); the history entry it pushes is marked `modal`. */
export const useTaskModal = () => {
  const router = useRouter();
  const navigate = useNavigate();
  return {
    open: (id: string): void => {
      void navigate({ to: ".", search: ((prev: Record<string, unknown>) => ({ ...prev, task: id })) as never, state: { modal: true } as never });
    },
    close: (): void => {
      if ((router.history.location.state as { modal?: boolean } | undefined)?.modal === true) { router.history.back(); return; }
      void navigate({ to: ".", search: ((prev: Record<string, unknown>) => ({ ...prev, task: undefined })) as never, replace: true });
    },
  };
};

const Body = ({ project, issue, activeSprint, onClose }: { readonly project: string; readonly issue: Issue; readonly activeSprint: string | null; readonly onClose: () => void }) => {
  const client = useQueryClient();
  const modal = useTaskModal();
  const openViewer = useOverlays((state) => state.openViewer);
  const [saved, setSaved] = useState(false);
  const [comment, setComment] = useState("");
  const [title, setTitle] = useState<string>(issue.title);
  const [description, setDescription] = useState<string>(issue.description ?? "");
  const lastId = useRef(issue.id);
  useEffect(() => { if (lastId.current !== issue.id) { lastId.current = issue.id; setTitle(issue.title); setDescription(issue.description ?? ""); } }, [issue]);

  const refresh = (): Promise<unknown> => client.invalidateQueries({ queryKey: ["rpc", project] });
  const guarded = async (action: () => Promise<unknown>): Promise<boolean> => {
    try { await action(); return true; } catch (cause) { toast(cause instanceof Error ? cause.message : "failed", true); return false; }
  };
  const save = async (patch: Record<string, unknown>): Promise<void> => {
    if (await guarded(() => rpc("issue.update", { id: issue.id, ...patch } as never, { project }))) {
      setSaved(true);
      setTimeout(() => setSaved(false), 1600);
      await refresh();
    }
  };
  const sendComment = (): void => {
    if (comment.trim() === "") return;
    void guarded(() => rpc("issue.comment", { id: issue.id, body: comment }, { project })).then((ok) => { if (ok) { setComment(""); return refresh(); } return undefined; });
  };
  const blobs = (issue.attachments as readonly { id?: string; name: string; mime: string; size?: number }[]).filter((attachment) => attachment.id !== undefined);
  const blockers = issue.dependencies.filter((edge) => edge.type === "blocks").map((edge) => edge.target);
  const summary = commentSummary(issue as never);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4" data-testid="task-modal">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-mono">{issue.id} · updated {age(String(issue.updatedAt))} ago</span>
        <Button size="sm" variant="ghost" className="ml-auto" id="modalClose" aria-label="close" title="esc" onClick={onClose}>✕</Button>
      </div>
      <h2 className="text-lg font-semibold">
        <Input aria-label="title" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => { if (title !== issue.title) void save({ title }); }} />
      </h2>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="inline-flex overflow-hidden rounded-md border border-border" role="group" aria-label="status">
          {STATUSES.map(([value, label]) => (
            <button key={value} data-status={value} aria-pressed={issue.status === value} className={`px-2 py-1 ${issue.status === value ? "bg-accent text-accent-foreground" : ""}`} onClick={() => void save({ status: value })}>{label}</button>
          ))}
        </span>
        <span className="inline-flex items-center gap-1">
          <Button size="sm" variant="outline" aria-label="lower priority" title="lower priority" onClick={() => void save({ priority: Math.min(3, issue.priority + 1) })}>−</Button>
          <Badge variant="outline" data-testid="priority" style={{ color: P_COLOR[issue.priority] ?? P_COLOR[3] }}>P{issue.priority}</Badge>
          <Button size="sm" variant="outline" aria-label="raise priority" title="raise priority" onClick={() => void save({ priority: Math.max(0, issue.priority - 1) })}>+</Button>
        </span>
        <Button size="sm" variant="outline" onClick={() => void guarded(() => rpc("issue.claim", { id: issue.id }, { project })).then(refresh)}>assign to me</Button>
        <Badge variant="outline">assignee <b>{issue.assignee ?? "—"}</b></Badge>
        {issue.status === "archived"
          ? <Button size="sm" variant="outline" onClick={() => void guarded(() => rpc("issue.unarchive", { id: issue.id }, { project })).then(() => { onClose(); return refresh(); })}>unarchive</Button>
          : <Button size="sm" variant="outline" onClick={() => void guarded(() => rpc("issue.archive", { id: issue.id }, { project })).then(() => { onClose(); return refresh(); })}>archive</Button>}
        {issue.sprintId !== undefined && issue.sprintId !== null ? <Badge variant="outline">sprint <b>{issue.sprintId}</b></Badge> : null}
        {issue.status !== "archived" && activeSprint !== null
          ? issue.sprintId === activeSprint
            ? <Button size="sm" variant="outline" title="move to backlog" onClick={() => void guarded(() => rpc("sprint.remove", { id: issue.id }, { project })).then(() => { onClose(); return refresh(); })}>− sprint</Button>
            : <Button size="sm" variant="outline" title={`move into ${activeSprint}`} onClick={() => void guarded(() => rpc("sprint.add", { id: issue.id }, { project })).then(() => { onClose(); return refresh(); })}>+ sprint</Button>
          : null}
        <TaskDoors project={project} issue={issue} />
      </div>
      {blockers.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1 text-xs text-red-500" data-testid="blockers">⚠ blocked by
          {blockers.map((blocker) => <button key={blocker} type="button" className="rounded border border-border px-2 py-0.5 font-mono" onClick={() => modal.open(blocker)}>{blocker}</button>)}
        </div>
      ) : null}
      <Textarea aria-label="description" placeholder="Describe the work…" value={description} onChange={(e) => setDescription(e.target.value)} onBlur={() => { if (description !== (issue.description ?? "")) void save({ description }); }} />
      {blobs.length > 0 ? (
        <div className="flex flex-wrap gap-2" data-testid="attachments">
          {blobs.map((attachment) => isImage(attachment.mime)
            ? <button key={attachment.id} type="button" className="atchip flex items-center gap-1 rounded border border-border px-2 py-1 text-xs" title="open in viewer" onClick={() => openViewer(project, issue.id, attachment.id!)}><img className="size-5 object-cover" src={blobUrl(project, issue.id, attachment.id!)} alt="" /> {attachment.name}</button>
            : <a key={attachment.id} className="atchip rounded border border-border px-2 py-1 text-xs underline" href={blobUrl(project, issue.id, attachment.id!)} target="_blank" rel="noopener">📎 {attachment.name} · {attachment.mime}</a>)}
        </div>
      ) : null}
      <Doors project={project} issue={issue} origin={window.location.origin} />
      <div className="flex flex-wrap gap-2 text-xs">
        <Badge variant="outline">labels <b>{issue.labels.join(", ") || "none"}</b></Badge>
        <Badge variant="outline">deps <b>{issue.dependencyCount}</b></Badge>
        <Badge variant="outline" id="mCommentsRow">{commentsLine(summary)}</Badge>
      </div>
      <div className="flex flex-col gap-2" data-testid="issue-comments">
        {issue.comments.map((entry) => (
          <div key={`${entry.createdAt}${entry.author}`} className="rounded-md border border-border p-2 text-sm">
            <span className="font-semibold">{entry.author}</span> <span className="text-xs text-muted-foreground">{age(String(entry.createdAt))} ago</span>
            <div className="whitespace-pre-wrap"><CommentBody body={entry.text} scope={{ project, id: issue.id }} /></div>
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <Input aria-label="add a comment" placeholder="Add a comment…" value={comment} onChange={(e) => setComment(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); sendComment(); } }} />
        <Button disabled={comment.trim() === ""} onClick={sendComment}>Comment</Button>
      </div>
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span>created {age(String(issue.createdAt))} ago</span>
        {issue.externalRef ? <span className="font-mono">{issue.externalRef}</span> : null}
        <span className={saved ? "text-emerald-500" : "invisible"} id="mSaved">✓ saved</span>
      </div>
    </div>
  );
};

/** Mounted once in the shell: shows the modal while `?task=<id>` is in the address. */
export const TaskModalHost = () => {
  const task = (useSearch({ strict: false }) as { task?: string }).task;
  const project = useCurrentProject();
  const modal = useTaskModal();
  const board = useRpcQuery("board.get", {}, { project: project ?? undefined, enabled: task !== undefined && project !== null });
  const issue = task === undefined ? undefined : board.data?.issues.find((candidate) => candidate.id === task);
  if (task === undefined || project === null) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) modal.close(); }}>
      <DialogContent className="h-auto max-h-[88vh] w-[min(760px,96vw)]" aria-describedby={undefined}>
        <DialogTitle className="sr-only">Task {task}</DialogTitle>
        <DialogDescription className="sr-only">Edit the task, comment on it, open its review.</DialogDescription>
        {issue === undefined
          ? <div className="p-6 text-sm text-muted-foreground">{board.isPending ? "Loading…" : `no task ${task}`}</div>
          : <Body project={project} issue={issue} activeSprint={board.data?.activeSprint?.id ?? null} onClose={modal.close} />}
      </DialogContent>
    </Dialog>
  );
};
