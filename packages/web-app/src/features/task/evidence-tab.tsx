import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { BoardIssue as Issue } from "@/lib/rpc";
import { useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { rpc, type RpcResult } from "@/lib/rpc";
import { cn } from "@/lib/utils";
import { toast } from "@/store/toast";
import { useArtifactViews } from "./diff-mount";
import { blobUrl, isImage } from "./format";
import type { TaskSearch } from "./search";
import { ThreadRow, threadStatus, type CommentRow } from "./threads";
import { draftFor, useTaskUi } from "./ui-store";

type TaskView = RpcResult<"review.taskview">;
export type EvidenceItem = TaskView["evidence"][number];

/**
 * The Evidence tab's items: the payload's `evidence` (it carries the kind); the
 * board row's blob attachments (with a mime type) until it loads (item 26).
 */
export const evidenceItems = (issue: Pick<Issue, "attachments">, view: TaskView | undefined): readonly EvidenceItem[] => {
  if (view !== undefined && Array.isArray(view.evidence)) return view.evidence;
  const out: EvidenceItem[] = [];
  for (const attachment of issue.attachments) {
    const row = attachment as { id?: unknown; name?: unknown; mime?: unknown };
    if (typeof row.id === "string" && typeof row.mime === "string" && row.mime !== "") {
      out.push({ id: row.id, name: typeof row.name === "string" && row.name !== "" ? row.name : row.id, mime: row.mime, kind: null });
    }
  }
  return out;
};

export const evidenceIndex = (items: readonly EvidenceItem[], evidence: string | undefined): number => Math.max(0, items.findIndex((item) => item.id === evidence));

const KIND_VARIANT = { mock: "secondary", before: "open", after: "done" } as const;

interface Props {
  readonly project: string;
  readonly issue: Issue;
  readonly view: TaskView | undefined;
  readonly search: TaskSearch;
}

export const EvidenceTab = ({ project, issue, view, search }: Props) => {
  const items = evidenceItems(issue, view);
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const viewer = useArtifactViews((state) => state.openViewer);
  const index = evidenceIndex(items, search.evidence);
  const cur = items[index];
  const draftKey = cur === undefined ? "" : `${project}/${issue.id}\u0000${cur.id}`;
  const draft = useTaskUi((state) => draftFor(state, draftKey));
  const setDraft = useTaskUi((state) => state.setEvidenceDraft);

  if (cur === undefined) {
    return (
      <div id="evNone" role="status" className="flex flex-col gap-1 rounded-md border border-dashed border-amber-500/50 p-4 text-sm">
        <span className="font-semibold text-amber-600 dark:text-amber-400">⚠ no evidence on this task</span>
        <span className="text-muted-foreground">
          nothing here shows what the work looks like — <code>tk attach {issue.id} --evidence &lt;file&gt; --kind mock|before|after</code>
        </span>
      </div>
    );
  }

  const rows: readonly CommentRow[] = (view?.comments.rows ?? []).filter((row) => row.location === `evidence:${cur.id}`);
  const open = rows.filter((row) => ["open", "sent"].includes(threadStatus(row))).length;
  const image = isImage(cur.mime);
  const src = (item: EvidenceItem): string => blobUrl(project, issue.id, item.id);

  const send = async (): Promise<void> => {
    const body = draft.trim();
    if (busy) return;
    if (body === "") { input.current?.focus(); return; }
    setBusy(true);
    try {
      await rpc("review.thread.create", { id: issue.id, evidenceId: cur.id, body }, { project });
      setDraft(draftKey, "");
      toast(`commented at evidence:${cur.id}`);
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "comment failed", true);
    }
    setBusy(false);
    void client.invalidateQueries({ queryKey: ["rpc", project] });
  };

  return (
    <div className="flex flex-col gap-3">
      {image ? (
        // Images go through <img> only: an SVG is never inlined (the blob route is sandboxed).
        <button type="button" data-testid="ev-big" title="click the image to comment on it" onClick={() => input.current?.focus()} className="grid max-h-[60vh] place-items-center overflow-hidden rounded-md border border-border bg-muted p-2">
          <img id="evImage" src={src(cur)} alt={cur.name} className="max-h-[56vh] max-w-full object-contain" />
        </button>
      ) : (
        <div className="rounded-md border border-border bg-muted p-6">
          <a className="underline" href={src(cur)} target="_blank" rel="noopener">📎 {cur.name} · {cur.mime}</a>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {cur.kind !== null ? <Badge variant={KIND_VARIANT[cur.kind as keyof typeof KIND_VARIANT] ?? "secondary"}>{cur.kind}</Badge> : null}
        <span className="font-mono" title={`evidence:${cur.id}`}>{cur.name}</span>
        <span className="text-muted-foreground">· {image ? "click the image to comment" : "comment below"}</span>
        <span className="flex-1" />
        {image ? <Button size="sm" variant="outline" onClick={() => viewer(project, issue.id, cur.id)} title="open in the viewer (zoom, pan)">⤢ zoom</Button> : null}
        <Badge variant={open > 0 ? "open" : "secondary"} title={`${rows.length} comment${rows.length === 1 ? "" : "s"} on this evidence · ${open} open`}>💬 {rows.length}</Badge>
      </div>
      <div id="evStrip" aria-label="evidence on the task" className="flex items-center gap-2 overflow-x-auto">
        <kbd className="rounded border border-border px-1 text-xs">h</kbd>
        {items.map((item) => {
          const on = item.id === cur.id;
          return (
            <Link
              key={item.id}
              to="/p/$key/tasks/$id"
              params={{ key: project, id: issue.id }}
              search={{ evidence: item.id, review: search.review }}
              replace
              aria-current={on ? "true" : undefined}
              title={item.name}
              data-ev-pick={item.id}
              className={cn("flex w-20 shrink-0 flex-col items-center gap-1 rounded-md border p-1 text-[11px]", on ? "border-primary" : "border-border")}
            >
              {isImage(item.mime) ? <img src={src(item)} alt="" loading="lazy" className="h-12 w-full object-cover" /> : <span className="grid h-12 place-items-center">📎</span>}
              <span className="max-w-full truncate">{item.kind ?? item.name}</span>
            </Link>
          );
        })}
        <kbd className="rounded border border-border px-1 text-xs">l</kbd>
        <span className="text-xs text-muted-foreground" data-testid="ev-pos">{index + 1} / {items.length}</span>
      </div>
      {rows.length > 0 ? (
        <div className="flex flex-col" data-testid="ev-threads">
          {rows.map((row) => <ThreadRow key={row.id} project={project} issueId={issue.id} row={row} thread={cur.id} />)}
        </div>
      ) : null}
      <div className="flex gap-2">
        <Input
          id="evComment"
          ref={input}
          maxLength={4000}
          autoComplete="off"
          aria-label="comment on this evidence"
          placeholder={`comment on this ${image ? "image" : "evidence"} — lands in the task's comments at evidence:${cur.id}`}
          value={draft}
          disabled={busy}
          onChange={(event) => setDraft(draftKey, event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            // stopPropagation: Enter here sends the comment; it never reaches a page-level Enter handler.
            event.preventDefault();
            event.stopPropagation();
            void send();
          }}
        />
        <Button onClick={() => void send()} disabled={busy}>Comment</Button>
      </div>
    </div>
  );
};
