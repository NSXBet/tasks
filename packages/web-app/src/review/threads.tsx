/**
 * Thread surface shared by the diff, file and evidence views: the header with
 * `send to agent`, the sent panel, thread cards (reply, edit, lifecycle) and
 * the composer card. Ported from the review island; behaviour is the same.
 */
import { useCallback, useRef, useState } from "react";
import { commentControls, commentStatusBadge, reviewHeaderLabel, sendableCount } from "@tasks/review/lifecycle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { type ReviewThreadApi } from "./data";
import { CommentBody } from "./comment-body";
import { age, displayBody, messageOf, threadStatus } from "./format";
import { toast } from "@/store/toast";
import type { Draft, ReviewCard, ReviewStatus, ReviewThread, ReviewThreadList } from "./types";

const pillVariant = (status: ReviewStatus): "done" | "sent" | "res" | "dis" => {
  switch (status) {
    case "sent": return "sent";
    case "resolved": return "res";
    case "dismissed": return "dis";
    default: return "done";
  }
};

const controlTitle: Record<"done" | "remove" | "reopen", string> = { done: "mark done", remove: "remove (dismiss)", reopen: "reopen" };

/** Sends every open comment as one batch; one request in flight at a time. */
export const useSendToAgent = (api: ReviewThreadApi) => {
  const [sent, setSent] = useState<readonly ReviewCard[]>([]);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const send = useCallback(async (): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      const result = await api.send();
      if (result.sent.length === 0) toast("nothing open to send", true);
      else setSent(result.sent);
    } catch (cause) {
      toast(`send failed: ${messageOf(cause, "request failed")}`, true);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }, [api]);
  const clear = useCallback(() => setSent([]), []);
  return { sent, sending, send, clear };
};

/** `COMMENTS · N open · K ✓` (or the `All resolved` banner) and the `send to agent (N)` batch button. */
export const ReviewHeader = ({ list, sending, onSend }: { list: ReviewThreadList | undefined; sending: boolean; onSend: () => void }) => {
  if (list === undefined) return null;
  const n = sendableCount(list.counts);
  return (
    <span className="inline-flex items-center gap-2">
      {list.allResolved
        ? <Badge variant="done" data-testid="review-header">All resolved</Badge>
        : <span className="text-xs font-semibold tracking-wide text-muted-foreground" data-testid="review-header">COMMENTS · {reviewHeaderLabel(list)}</span>}
      <Button size="sm" variant="outline" disabled={n === 0 || sending} title="send every open comment to the agent as one batch" onClick={onSend}>
        send to agent ({n})
      </Button>
    </span>
  );
};

/** The cards the last send handed to the agent: `location · author · body` (text nodes only). */
export const SentPanel = ({ sent, onClear }: { sent: readonly ReviewCard[]; onClear: () => void }) => {
  if (sent.length === 0) return null;
  return (
    <div className="rounded-md border border-sky-500/40 bg-sky-500/10 p-2 text-xs" data-testid="sent-panel">
      <div className="flex items-center justify-between font-semibold">
        <span>sent to agent · {sent.length}</span>
        <button className="px-1 text-muted-foreground hover:text-foreground" title="clear" aria-label="clear sent" onClick={onClear}>×</button>
      </div>
      {sent.map((card) => (
        <div className="mt-1 font-mono" key={card.id}>{card.location} · {card.author} · {displayBody(card.body)}</div>
      ))}
    </div>
  );
};

const locationOf = (thread: ReviewThread): string =>
  thread.evidenceId !== undefined
    ? `evidence:${thread.evidenceId}`
    : thread.line !== undefined
      ? `${thread.side === "old" ? "old" : "new"} · ${thread.endLine !== undefined && thread.endLine > thread.line ? `lines ${thread.line}–${thread.endLine}` : `line ${thread.line}`}`
      : "file-level";

/** One stored thread: status pill, location, lifecycle controls, comments (edit own), reply. */
export const ThreadCard = ({ thread, actor, api }: { thread: ReviewThread; actor: string; api: ReviewThreadApi }) => {
  const [reply, setReply] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    try { await fn(); return true; } catch (cause) { toast(messageOf(cause, "action failed"), true); return false; }
  };
  const status = threadStatus(thread);
  const closed = status === "resolved" || status === "dismissed";
  const submitReply = (): void => {
    const body = reply.trim();
    if (!body) return;
    setReply("");
    void run(() => api.reply(thread.id, body));
  };
  const startEdit = (id: string, body: string): void => { setEditingId(id); setEditText(displayBody(body)); };
  return (
    <div className={cn("my-1 rounded-md border border-border bg-card p-2 text-sm text-card-foreground", closed && "opacity-70")} data-testid="thread-card" data-thread={thread.id} data-status={status}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={pillVariant(status)}>{commentStatusBadge(status)}</Badge>
        <span className={cn("text-xs text-muted-foreground", thread.line !== undefined && "font-mono")}>{locationOf(thread)}</span>
        <span className="ml-auto flex gap-1">
          {commentControls(status).map((control) => (
            <Button key={control.key} size="sm" variant="outline" className="h-6 px-2" title={controlTitle[control.key]} onClick={() => void run(() => api.setStatus(thread.id, control.to as "open" | "resolved" | "dismissed"))}>
              {control.label}
            </Button>
          ))}
        </span>
      </div>
      <div className="mt-1 space-y-1">
        {thread.comments.map((c) => (
          <div key={c.id} data-testid="comment">
            <span className="font-semibold">{c.author}</span>
            {c.author === actor ? <Badge className="ml-1 uppercase">you</Badge> : null}
            <span className="ml-2 text-xs text-muted-foreground">{age(c.createdAt)} ago</span>
            <br />
            {editingId === c.id ? (
              <span className="block">
                <Textarea rows={2} value={editText} aria-label="edit comment" onChange={(e) => setEditText(e.target.value)} />
                <span className="mt-1 flex gap-1">
                  <Button size="sm" variant="outline" onClick={() => {
                    const text = editText.trim();
                    if (!text) return;
                    void run(() => api.editComment(thread.id, c.id, text)).then((ok) => { if (ok) setEditingId(null); });
                  }}>save</Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>cancel</Button>
                </span>
              </span>
            ) : (
              <span onDoubleClick={() => startEdit(c.id, c.body)} className="whitespace-pre-wrap">
                <CommentBody body={displayBody(c.body)} scope={api.scope} />
                {c.editedAt !== undefined ? <span className="text-xs text-muted-foreground"> · edited</span> : null}
                {c.author === actor ? <button className="ml-2 text-xs text-muted-foreground hover:text-foreground" onClick={() => startEdit(c.id, c.body)}>edit</button> : null}
              </span>
            )}
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-1">
        <Input
          placeholder="Reply…"
          aria-label="reply"
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") submitReply(); }}
        />
        <Button size="sm" variant="outline" onClick={submitReply}>Reply</Button>
      </div>
    </div>
  );
};

const draftLocation = (draft: Draft): string =>
  draft.evidenceId !== undefined
    ? `evidence:${draft.evidenceId}`
    : `${draft.side === "old" ? "old" : "new"} · ${draft.line > 0 ? (draft.endLine !== undefined && draft.endLine > draft.line ? `lines ${draft.line}–${draft.endLine}` : `line ${draft.line}`) : "file"}`;

const draftPlaceholder = (draft: Draft): string =>
  draft.evidenceId !== undefined
    ? "comment on the evidence…"
    : draft.line > 0 ? (draft.endLine !== undefined && draft.endLine > draft.line ? "Comment on this block…" : "Comment on this line…") : "Comment on this file…";

/** Composer for a new thread anchored to a clicked line, a doc block, the file, or an evidence item. */
export const DraftCard = ({ draft, actor, api, cancel, persistent = false, inputId }: {
  draft: Draft;
  actor: string;
  api: ReviewThreadApi;
  cancel: () => void;
  /** An always-open composer (the evidence view's): no cancel button. */
  persistent?: boolean;
  /** DOM id for the textarea, so a click elsewhere (the evidence image) can focus it. */
  inputId?: string;
}) => {
  const [body, setBody] = useState("");
  const create = async (): Promise<void> => {
    const text = body.trim();
    if (!text) return;
    try {
      await api.create(draft.evidenceId !== undefined
        ? { evidenceId: draft.evidenceId, body: text }
        : {
          filePath: draft.filePath,
          body: text,
          ...(draft.line > 0 ? { line: draft.line, side: draft.side } : {}),
          ...(draft.line > 0 && draft.endLine !== undefined && draft.endLine > draft.line ? { endLine: draft.endLine } : {}),
        });
      setBody("");
      cancel();
    } catch (cause) {
      toast(messageOf(cause, "comment failed"), true);
    }
  };
  return (
    <div className="my-1 rounded-md border border-dashed border-ring bg-card p-2 text-sm" data-testid="draft-card">
      <div className="flex items-center gap-2">
        <Badge variant="done">new comment</Badge>
        <span className="font-mono text-xs text-muted-foreground">{draftLocation(draft)}</span>
        <span className="text-xs text-muted-foreground">{actor}</span>
      </div>
      <Textarea
        className="mt-1"
        id={inputId}
        rows={3}
        placeholder={draftPlaceholder(draft)}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void create(); }}
      />
      <div className="mt-1 flex items-center gap-2">
        <Button size="sm" onClick={() => void create()}>Comment</Button>
        {persistent ? null : <Button size="sm" variant="ghost" onClick={cancel}>cancel</Button>}
        <span className="text-xs text-muted-foreground">⌘↵ to submit</span>
      </div>
    </div>
  );
};
