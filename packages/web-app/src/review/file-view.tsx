/**
 * File artifact view (`/p/<key>/tasks/<id>/file?path=`): one worktree file rendered in full.
 * DOC (`.md`/`.markdown`): server-rendered blocks with a gutter `＋`; CODE: `@pierre/diffs` `File`,
 * every line commentable. Whole-file comments and the thread panel sit beside it, over the same
 * thread store as the diff.
 */
import type { LineAnnotation } from "@pierre/diffs";
import { File } from "@pierre/diffs/react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { isDocPath } from "@tasks/review/taskview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { rpc, RpcError } from "@/lib/rpc";
import { rpcKey } from "@/lib/queries";
import { Crumbs } from "./crumbs";
import { useActor, useThreadApi, useThreadList } from "./data";
import { messageOf, patchHash, threadCounts } from "./format";
import { useAppTheme } from "./theme";
import { DraftCard, ReviewHeader, SentPanel, ThreadCard, useSendToAgent } from "./threads";
import type { DocBlock, Draft, ReviewThread } from "./types";

interface AnnotationMeta { threads: ReviewThread[]; draft: boolean }
type FileAnnotation = LineAnnotation<AnnotationMeta>;

export const FileView = ({ project, issueId, path }: { readonly project: string; readonly issueId: string; readonly path: string }) => {
  const doc = isDocPath(path);
  const theme = useAppTheme();
  const actor = useActor(project);
  const api = useThreadApi(project, issueId);
  const sender = useSendToAgent(api);
  const [draft, setDraft] = useState<Draft | null>(null);
  const fileQuery = useQuery({
    queryKey: rpcKey(project, "review.file.read", { id: issueId, path, render: doc ? "doc" : "" }),
    queryFn: ({ signal }) => rpc("review.file.read", { id: issueId, path, ...(doc ? { render: "doc" } : {}) }, { project, signal }),
    retry: (count, cause) => !(cause instanceof RpcError) && count < 1,
  });
  const listQuery = useThreadList(project, issueId);
  const list = listQuery.data;
  const threads = useMemo((): readonly ReviewThread[] => list?.threads ?? [], [list]);
  const fileThreads = useMemo(
    () => threads.filter((thread) => thread.filePath === path).slice().sort((a, b) => (a.line ?? 0) - (b.line ?? 0)),
    [threads, path],
  );
  const contents = fileQuery.data?.contents ?? null;
  const blocks: readonly DocBlock[] = fileQuery.data?.blocks ?? [];

  const annotations = useMemo((): FileAnnotation[] => {
    const groups = new Map<number, FileAnnotation>();
    const group = (line: number): FileAnnotation => {
      const found = groups.get(line);
      if (found !== undefined) return found;
      const created: FileAnnotation = { lineNumber: line, metadata: { threads: [], draft: false } };
      groups.set(line, created);
      return created;
    };
    for (const thread of fileThreads) if (thread.line !== undefined && thread.line > 0) group(thread.line).metadata.threads.push(thread);
    if (draft !== null && draft.line > 0) group(draft.line).metadata.draft = true;
    return [...groups.values()];
  }, [fileThreads, draft]);

  // Content-derived cache key so a live refresh never repaints a stale highlight.
  const file = useMemo(
    () => (contents === null ? null : { name: path, contents, cacheKey: `${issueId}:${path}:${patchHash(contents)}` }),
    [contents, path, issueId],
  );

  const back = <Crumbs project={project} issueId={issueId} leaf="file" />;
  if (fileQuery.error !== null) {
    const cause = fileQuery.error;
    const message = cause instanceof RpcError && (cause.kind === "missing" || cause.status === 404) ? `file not in the worktree: ${path}` : messageOf(cause, "failed to load file");
    return (
      <div className="flex flex-col items-start gap-2 p-4 text-sm">
        <div className="flex items-center gap-2">{back}<Badge className="font-mono">{issueId}/{path}</Badge></div>
        <div role="alert">{message}</div>
        <Button size="sm" variant="outline" onClick={() => void fileQuery.refetch()}>retry</Button>
      </div>
    );
  }
  if (file === null) return <div className="p-4 text-sm text-muted-foreground">loading {path}…</div>;

  const counts = threadCounts(fileThreads);
  // DOC: each line thread renders under the first block its line..endLine overlaps (else the last block before it).
  const docThreads = new Map<number, ReviewThread[]>();
  if (doc) {
    for (const thread of fileThreads) {
      if (thread.line === undefined || thread.line <= 0) continue;
      const start = thread.line;
      const end = thread.endLine ?? thread.line;
      let index = blocks.findIndex((block) => block.line <= end && block.endLine >= start);
      if (index < 0) index = blocks.reduce((found, block, i) => (block.line <= start ? i : found), blocks.length > 0 ? 0 : -1);
      if (index < 0) continue;
      docThreads.set(index, [...(docThreads.get(index) ?? []), thread]);
    }
  }
  const hintBlock = draft !== null && draft.line > 0 ? { line: draft.line, endLine: draft.endLine ?? draft.line } : blocks[0];
  const hintRange = hintBlock === undefined ? "lines a–b" : `lines ${hintBlock.line}–${hintBlock.endLine}`;
  const newDraft = (line: number): void => setDraft({ filePath: path, line, side: "new" });
  const draftCard = () => draft === null ? null : <DraftCard draft={draft} actor={actor} api={api} cancel={() => setDraft(null)} />;
  const renderAnnotation = (annotation: FileAnnotation) => (
    <div key="ann" className="px-2 font-sans">
      {annotation.metadata?.threads.map((thread) => <ThreadCard key={thread.id} thread={thread} actor={actor} api={api} />)}
      {annotation.metadata?.draft ? draftCard() : null}
    </div>
  );

  return (
    <div className="flex h-screen min-w-0 flex-col" data-testid="file-view">
      <div className="flex flex-wrap items-center gap-3 border-b border-border bg-muted px-3 py-2 text-xs">
        {back}
        <span className="font-semibold">file</span>
        <span className="font-mono">{issueId}/{path}</span>
        <Badge data-testid="file-mode">{doc ? "DOC" : "CODE"}</Badge>
        <span className="flex items-center gap-2">
          <Badge data-testid="file-counts">{counts.open} open · {counts.resolved} ✓</Badge>
          <Button size="sm" variant="outline" onClick={() => newDraft(0)}>＋ comment on file</Button>
        </span>
      </div>
      <div className="flex min-h-0 flex-1">
        {doc ? (
          <div className="min-w-0 flex-1 overflow-auto p-4">
            {blocks.length === 0 ? <div className="text-sm text-muted-foreground">empty document</div> : null}
            {blocks.map((block, index) => {
              const range = block.endLine > block.line ? `lines ${block.line}–${block.endLine}` : `line ${block.line}`;
              const own = docThreads.get(index) ?? [];
              const drafting = draft !== null && draft.line === block.line && draft.line > 0;
              return (
                <div className="group flex gap-2" data-line={block.line} data-end-line={block.endLine} key={`${block.line}-${block.endLine}`}>
                  <button
                    className="mt-1 h-6 w-6 shrink-0 rounded border border-transparent text-muted-foreground opacity-40 hover:border-border hover:opacity-100 group-hover:opacity-100"
                    aria-label={`comment on ${range}`}
                    title={`comment on ${range}`}
                    onClick={() => setDraft({ filePath: path, line: block.line, side: "new", ...(block.endLine > block.line ? { endLine: block.endLine } : {}) })}
                  >
                    ＋
                  </button>
                  <div className="min-w-0 flex-1">
                    {/* Server-rendered by Bun.markdown with raw HTML disabled and unsafe href/src scrubbed. */}
                    <div className="doc-html" dangerouslySetInnerHTML={{ __html: block.html }} />
                    {own.length > 0 || drafting ? (
                      <div>
                        {own.map((thread) => <ThreadCard key={thread.id} thread={thread} actor={actor} api={api} />)}
                        {drafting ? draftCard() : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="min-w-0 flex-1 overflow-auto">
            <File
              file={file}
              lineAnnotations={annotations}
              renderAnnotation={renderAnnotation}
              options={{ theme: { dark: "pierre-dark", light: "pierre-light" }, themeType: theme, onLineClick: (props) => newDraft(props.lineNumber) }}
            />
          </div>
        )}
        <aside className="w-96 shrink-0 space-y-2 overflow-auto border-l border-border p-3" aria-label="comments">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Comments<span className="ml-1 font-normal">· {fileThreads.length}</span></div>
          <ReviewHeader list={list} sending={sender.sending} onSend={() => void sender.send()} />
          <SentPanel sent={sender.sent} onClear={sender.clear} />
          {draft !== null && draft.line === 0 ? draftCard() : null}
          {fileThreads.map((thread) => <ThreadCard key={thread.id} thread={thread} actor={actor} api={api} />)}
          {fileThreads.length === 0 && (draft === null || draft.line > 0)
            ? <div className="text-[11px] text-muted-foreground">{doc ? "no comments on this doc · ＋ beside a block or ＋ comment on file" : "no comments on this file · click a line or ＋ comment on file"}</div>
            : null}
          {doc ? <div className="text-[11px] text-muted-foreground" data-testid="doc-hint">whole file (＋ comment on file) · selection → {hintRange} (gutter ＋)</div> : null}
          <div className="text-[11px] text-muted-foreground">docs render as docs · code renders as code · same comment surface on both</div>
        </aside>
      </div>
    </div>
  );
};
