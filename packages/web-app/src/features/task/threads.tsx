import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";
import type { RpcResult } from "@/lib/rpc";
import { evidenceHref, fileHref } from "./diff-mount";

export type CommentRow = RpcResult<"review.taskview">["comments"]["rows"][number];

/** Status glyph and tone: ○ open, ↗ sent, ✓ resolved, ⊘ dismissed. Unknown or missing status reads as open. */
export const THREAD_GLYPH: Readonly<Record<string, readonly [string, "open" | "done"]>> = {
  open: ["○", "open"],
  sent: ["↗", "open"],
  resolved: ["✓", "done"],
  dismissed: ["⊘", "done"],
};

export const threadStatus = (row: { readonly status?: string }): string => (row.status !== undefined && row.status in THREAD_GLYPH ? row.status : "open");

const EVIDENCE_LOCATION = /^evidence:(ev-[a-z0-9]{6})/;

/** The evidence id a comment row was made at, or null. */
export const evidenceOfRow = (row: Pick<CommentRow, "location">): string | null => EVIDENCE_LOCATION.exec(row.location)?.[1] ?? null;

interface Props {
  readonly project: string;
  readonly issueId: string;
  readonly row: CommentRow;
  /** Evidence tab: the row opens the thread itself (reply, resolve, dismiss) in the evidence artifact view. */
  readonly thread?: string;
  /** The bundle to carry on the in-place link an evidence row makes in the Comments tab (`?evidence=`). */
  readonly review?: string | undefined;
}

/** One comment of the task's single store (2.4 item 28): avatar letter, glyph, first line, `→ location`. */
export const ThreadRow = ({ project, issueId, row, thread, review }: Props) => {
  const status = threadStatus(row);
  const [glyph, tone] = THREAD_GLYPH[status]!;
  const cells = (
    <>
      <span className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-[11px] font-semibold" title={row.author}>{(row.author || "?").slice(0, 1)}</span>
      <span className={cn("shrink-0", tone === "open" ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400")} title={status}>{glyph}</span>
      <span className="min-w-0 flex-1 truncate">{row.first}</span>
      <span className="shrink-0 font-mono text-xs text-muted-foreground">→ {row.location}</span>
    </>
  );
  const cls = "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent";
  if (thread !== undefined) return <a className={cls} data-testid="thread-row" href={evidenceHref(project, issueId, thread)} title="open the thread — reply, resolve, dismiss">{cells}</a>;
  if (row.filePath !== null) return <a className={cls} data-testid="thread-row" href={fileHref(project, issueId, row.filePath)} title={`open ${row.filePath}`}>{cells}</a>;
  const ev = evidenceOfRow(row);
  if (ev !== null) {
    return (
      <Link to="/p/$key/tasks/$id" params={{ key: project, id: issueId }} search={{ evidence: ev, review }} className={cls} data-testid="thread-row" title={`show ${ev} in the Evidence tab`}>
        {cells}
      </Link>
    );
  }
  return <div className={cls} data-testid="thread-row">{cells}</div>;
};
