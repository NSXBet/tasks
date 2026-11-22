/**
 * Evidence artifact view (`/p/<key>/tasks/<id>/file?evidence=<ev-id>`): one evidence item, the
 * threads pinned to it, and a persistent composer that posts `{evidenceId, body}`.
 * Blobs stay the plain URL `/api/issue/:id/blob/:ref`, shown only through `<img>`.
 */
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Crumbs } from "./crumbs";
import { useActor, useReviewPayload, useThreadApi, useThreadList } from "./data";
import { evidenceThreadsOf, messageOf, threadCounts } from "./format";
import { DraftCard, ReviewHeader, SentPanel, ThreadCard, useSendToAgent } from "./threads";

export const blobUrl = (issueId: string, ref: string): string => `/api/issue/${encodeURIComponent(issueId)}/blob/${encodeURIComponent(ref)}`;

export const EvidenceView = ({ project, issueId, evidenceId }: { readonly project: string; readonly issueId: string; readonly evidenceId: string }) => {
  const actor = useActor(project);
  const api = useThreadApi(project, issueId);
  const sender = useSendToAgent(api);
  const payload = useReviewPayload(project, issueId);
  const listQuery = useThreadList(project, issueId);
  const list = listQuery.data;
  const items = payload.data?.evidence;
  const item = items?.find((entry) => entry.id === evidenceId);
  const threads = evidenceThreadsOf(list?.threads ?? [], evidenceId);
  const back = <Crumbs project={project} issueId={issueId} leaf="evidence" />;
  const error = payload.error ?? listQuery.error;

  if (error !== null || (items !== undefined && item === undefined)) {
    return (
      <div className="flex flex-col items-start gap-2 p-4 text-sm">
        <div className="flex items-center gap-2">{back}<Badge className="font-mono">{issueId}/evidence:{evidenceId}</Badge></div>
        <div role="alert">{error !== null ? messageOf(error, "failed to load evidence") : `evidence not found: ${evidenceId}`}</div>
        <Button size="sm" variant="outline" onClick={() => { void payload.refetch(); void listQuery.refetch(); }}>retry</Button>
      </div>
    );
  }
  if (item === undefined) return <div className="p-4 text-sm text-muted-foreground">loading evidence:{evidenceId}…</div>;

  const counts = threadCounts(threads);
  const composer = `ev-compose-${item.id}`;
  return (
    <div className="flex h-screen min-w-0 flex-col" data-testid="evidence-view">
      <div className="flex flex-wrap items-center gap-3 border-b border-border bg-muted px-3 py-2 text-xs">
        {back}
        <span className="font-semibold">file</span>
        <span className="font-mono">{issueId} / {item.name}</span>
        <Badge data-testid="file-mode">EVIDENCE</Badge>
        <Badge data-testid="file-counts">{counts.open} open · {counts.resolved} ✓</Badge>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 space-y-2 overflow-auto p-4">
          <div className="font-mono text-xs text-muted-foreground">evidence:{item.id} · {item.name} · {item.mime}</div>
          {item.mime.startsWith("image/") ? (
            <img
              className="max-h-[75vh] max-w-full cursor-pointer rounded-md border border-border"
              src={blobUrl(issueId, item.id)}
              alt={item.name}
              title="click to comment on the evidence"
              onClick={() => document.getElementById(composer)?.focus()}
            />
          ) : (
            <Badge title={item.mime}>{item.name} · {item.mime}</Badge>
          )}
        </div>
        <aside className="w-96 shrink-0 space-y-2 overflow-auto border-l border-border p-3" aria-label="comments">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Comments<span className="ml-1 font-normal">· {threads.length}</span></div>
          <ReviewHeader list={list} sending={sender.sending} onSend={() => void sender.send()} />
          <SentPanel sent={sender.sent} onClear={sender.clear} />
          {threads.map((thread) => <ThreadCard key={thread.id} thread={thread} actor={actor} api={api} />)}
          <DraftCard
            draft={{ filePath: `evidence:${item.id}`, line: 0, side: "new", evidenceId: item.id }}
            actor={actor}
            api={api}
            cancel={() => {}}
            persistent
            inputId={composer}
          />
          <div className="text-[11px] text-muted-foreground">docs render as docs · code renders as code · same comment surface on both</div>
        </aside>
      </div>
    </div>
  );
};
