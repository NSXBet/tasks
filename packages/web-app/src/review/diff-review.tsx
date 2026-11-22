/**
 * The diff review surface (the island's `diff` and `modal` modes as a normal component):
 * the changeset diff rendered with @pierre/diffs plus real comment threads over the review verbs.
 *
 * - `page`: full-page review: file list, file bar, inline and file-level drafts, thread cards,
 *   send to agent, edit mode, `[` `]` `l` keys.
 * - `modal`: one file framed for the task view's diff modal (`<DiffModal>`): no file list, edit
 *   mode or send button; `C` opens the file composer, Esc closes; `initialHunk` scrolls a hunk in.
 *
 * Edit mode rebuilds the file's diff from the full base + worktree contents (`parseDiffFromFile`,
 * so @pierre's Editor can attach) and saves through `review.file.write`. While the editor holds
 * unsaved changes the shown payload is frozen: live refreshes land when the edit is saved or discarded.
 */
import { parseDiffFromFile, parsePatchFiles, type DiffLineAnnotation, type FileContents, type FileDiffMetadata } from "@pierre/diffs";
import { Editor } from "@pierre/diffs/edit";
import { EditProvider, FileDiff } from "@pierre/diffs/react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Badge, badgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { rpc, RpcError } from "@/lib/rpc";
import { cn } from "@/lib/utils";
import { Crumbs } from "./crumbs";
import { useActor, useReviewPayload, useThreadApi, useThreadList, invalidateReview } from "./data";
import { CHANGE_LETTER, annotationToSide, inEditable, messageOf, patchHash, scrollToHunk, sideToAnnotation } from "./format";
import { useAppTheme } from "./theme";
import { toast } from "@/store/toast";
import { DraftCard, ReviewHeader, SentPanel, ThreadCard, useSendToAgent } from "./threads";
import type { Draft, ReviewThread } from "./types";
import { useQueryClient } from "@tanstack/react-query";

interface AnnotationMeta {
  threads: ReviewThread[];
  draft: boolean;
}
type DiffAnnotation = DiffLineAnnotation<AnnotationMeta>;

interface EditSession {
  readonly path: string;
  /** Bumped per rebuild: keys the FileDiff remount and the editor's cache keys. */
  readonly gen: number;
  /** Base-side contents; null when the file is new on the branch. */
  readonly base: string | null;
  /** Worktree contents the session was built from (the clean state). */
  readonly contents: string;
  readonly fileDiff: FileDiffMetadata;
}

export interface DiffReviewProps {
  readonly project: string;
  readonly issueId: string;
  readonly mode?: "page" | "modal";
  /** Preselects this file when it is in the patch (`/diff?file=`); in the modal it is the file shown. */
  readonly initialFile?: string | undefined;
  /** Modal: scroll this 0-based hunk of `initialFile` into view after the first render (MINIMAP bar). */
  readonly initialHunk?: number | null | undefined;
  /** Page: opens the artifact view for a file row (`view file`). */
  readonly onOpenFile?: ((path: string) => void) | undefined;
  /** Modal: `⤢ full view`. */
  readonly onExpand?: ((path: string) => void) | undefined;
  /** Modal: `esc close` / Escape. */
  readonly onClose?: (() => void) | undefined;
  /** Page inside the task view's Diff tab: no breadcrumb, page-height instead of a scroll box. */
  readonly embedded?: boolean;
}

const STATUS_TONE: Record<string, "done" | "open" | "destructive"> = { A: "done", M: "open", R: "open", D: "destructive" };

const Chip = ({ children, mono = false, ...rest }: { children: ReactNode; mono?: boolean } & React.HTMLAttributes<HTMLSpanElement>) => (
  <span className={cn(badgeVariants({ variant: "secondary" }), mono && "font-mono")} {...rest}>{children}</span>
);

export const DiffReview = ({ project, issueId, mode = "page", initialFile, initialHunk, onOpenFile, onExpand, onClose, embedded }: DiffReviewProps) => {
  const modal = mode === "modal";
  const client = useQueryClient();
  const bodyRef = useRef<HTMLDivElement>(null);
  const actor = useActor(project);
  const payloadQuery = useReviewPayload(project, issueId);
  const listQuery = useThreadList(project, issueId);
  const api = useThreadApi(project, issueId);
  const sender = useSendToAgent(api);
  const theme = useAppTheme();
  const [selectedPath, setSelectedPath] = useState<string | null>(initialFile ?? null);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** `l` toggles the line-number gutter. */
  const [lineNumbers, setLineNumbers] = useState(true);

  /* Edit mode ------------------------------------------------------- */
  const [editing, setEditing] = useState<EditSession | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<string | null>(null);
  const [discardArmed, setDiscardArmed] = useState(false);
  const editingRef = useRef<EditSession | null>(null);
  const dirtyRef = useRef(false);
  const draftContents = useRef<string | null>(null);
  const editGen = useRef(0);
  editingRef.current = editing;
  dirtyRef.current = dirty;

  // Live refresh deferral: while the editor is dirty the shown payload stays frozen; the newest one
  // (already fetched) shows as soon as the edit is saved or discarded.
  const frozen = useRef<typeof payloadQuery.data>(undefined);
  if (!dirty) frozen.current = undefined;
  else if (frozen.current === undefined) frozen.current = payloadQuery.data;
  const payload = dirty ? frozen.current : payloadQuery.data;
  const list = listQuery.data;
  const threads = useMemo((): readonly ReviewThread[] => list?.threads ?? [], [list]);
  const error = payloadQuery.error ?? listQuery.error;
  const reload = useCallback((): void => { void payloadQuery.refetch(); void listQuery.refetch(); }, [payloadQuery, listQuery]);

  const loadEdit = useCallback(async (path: string, force: boolean): Promise<void> => {
    try {
      const [baseText, worktreeText] = await Promise.all([
        rpc("review.file.read", { id: issueId, path, side: "base" }, { project }).then((r) => r.contents).catch((cause: unknown) => {
          if (cause instanceof RpcError && (cause.kind === "missing" || cause.status === 404)) return null;
          throw cause;
        }),
        rpc("review.file.read", { id: issueId, path }, { project }).then((r) => r.contents),
      ]);
      const current = editingRef.current;
      if (!force && current !== null && current.path === path && current.base === baseText && current.contents === worktreeText) return;
      editGen.current += 1;
      const gen = editGen.current;
      const oldFile: FileContents | null = baseText === null ? null : { name: path, contents: baseText, cacheKey: `${issueId}:${path}:base:${gen}` };
      const newFile: FileContents = { name: path, contents: worktreeText, cacheKey: `${issueId}:${path}:${gen}` };
      draftContents.current = worktreeText;
      setEditing({ path, gen, base: baseText, contents: worktreeText, fileDiff: parseDiffFromFile(oldFile, newFile) });
    } catch (cause) {
      const message = `cannot edit ${path}: ${messageOf(cause, "load failed")}`;
      setSaveState(message);
      toast(message, true);
    }
  }, [issueId, project]);

  const leaveEdit = useCallback((): void => {
    setEditing(null);
    setDirty(false);
    setDiscardArmed(false);
    setSaveState(null);
    draftContents.current = null;
  }, []);

  // A fresh payload while editing (and clean): rebuild the session around what the worktree now holds.
  const livePatch = payloadQuery.data?.patch;
  useEffect(() => {
    const session = editingRef.current;
    if (session !== null && !dirtyRef.current) void loadEdit(session.path, false);
  }, [livePatch, loadEdit]);

  const save = useCallback(async (): Promise<void> => {
    const session = editingRef.current;
    const contents = draftContents.current;
    if (session === null || contents === null) return;
    setSaveState("saving…");
    try {
      await rpc("review.file.write", { id: issueId, path: session.path, contents }, { project });
      setDirty(false);
      dirtyRef.current = false;
      setDiscardArmed(false);
      setSaveState("saved");
      await invalidateReview(client, project);
      await loadEdit(session.path, false);
    } catch (cause) {
      const message = `save failed: ${messageOf(cause, "write failed")}`;
      setSaveState(message);
      toast(message, true);
    }
  }, [issueId, project, client, loadEdit]);

  const discard = useCallback((): void => { leaveEdit(); }, [leaveEdit]);

  // `discard?` disarms itself after 4s (no native confirm in the editor bar).
  useEffect(() => {
    if (!discardArmed) return;
    const timer = setTimeout(() => setDiscardArmed(false), 4_000);
    return () => clearTimeout(timer);
  }, [discardArmed]);

  /** Creation-time editor options (one Editor per session): onChange tracks the draft through refs. */
  const editorOptions = useMemo(() => ({
    onChange: (file: FileContents): void => {
      draftContents.current = file.contents;
      const session = editingRef.current;
      const changed = session === null || file.contents !== session.contents;
      if (changed !== dirtyRef.current) { dirtyRef.current = changed; setDirty(changed); }
      if (changed) setSaveState(null);
    },
  }), [editing?.gen]); // eslint-disable-line react-hooks/exhaustive-deps

  const files = useMemo((): readonly FileDiffMetadata[] => {
    if (payload?.patch === null || payload?.patch === undefined || payload.patch === "") return [];
    // Content-derived cache keys: without them FileDiff keys its highlight cache by file name and a
    // live refresh would repaint stale hunks.
    return parsePatchFiles(payload.patch, `p${patchHash(payload.patch)}`).flatMap((parsed) => parsed.files);
  }, [payload]);

  // Default selection: first file that still exists under its new name. Waits for the payload so a
  // seeded `initialFile` is not dropped before load.
  useEffect(() => {
    if (payload === undefined) return;
    if (selectedPath !== null && files.some((f) => f.name === selectedPath)) return;
    setSelectedPath(files.length > 0 ? files[0]!.name : null);
  }, [payload, files, selectedPath]);

  const selected = useMemo(
    () => (selectedPath === null ? null : files.find((f) => f.name === selectedPath) ?? null),
    [files, selectedPath],
  );

  // Stable options: a new object each render would force FileDiff to repaint under a live editor.
  const selectedPathRef = useRef(selectedPath);
  selectedPathRef.current = selectedPath;
  const diffOptions = useMemo(() => ({
    theme: { dark: "pierre-dark", light: "pierre-light" } as const,
    themeType: theme,
    disableLineNumbers: !lineNumbers,
    onLineClick: (props: { lineNumber: number; annotationSide: "deletions" | "additions" }) => {
      const path = selectedPathRef.current;
      if (path !== null) setDraft({ filePath: path, line: props.lineNumber, side: annotationToSide(props.annotationSide) });
    },
  }), [theme, lineNumbers]);

  /** File-level threads (no line) on the selected file, shown in the file bar. */
  const fileLevelThreads = useMemo(
    () => threads.filter((thread) => thread.filePath === selectedPath && (thread.line === undefined || thread.line <= 0)),
    [threads, selectedPath],
  );

  /** Threads + open draft grouped per diff line for the selected file. */
  const annotations = useMemo((): DiffAnnotation[] => {
    if (selectedPath === null) return [];
    const groups = new Map<string, DiffAnnotation>();
    const group = (side: "deletions" | "additions", line: number): DiffAnnotation => {
      const key = `${side}:${line}`;
      const found = groups.get(key);
      if (found !== undefined) return found;
      const created: DiffAnnotation = { side, lineNumber: line, metadata: { threads: [], draft: false } };
      groups.set(key, created);
      return created;
    };
    for (const thread of threads) {
      if (thread.filePath !== selectedPath || thread.line === undefined || thread.line <= 0) continue;
      group(sideToAnnotation(thread.side ?? "new"), thread.line).metadata.threads.push(thread);
    }
    if (draft !== null && draft.filePath === selectedPath && draft.line > 0) {
      group(sideToAnnotation(draft.side), draft.line).metadata.draft = true;
    }
    return [...groups.values()];
  }, [threads, draft, selectedPath]);

  // The diff's own keys, full page only: `]` / `[` next / previous hunk (crossing into the next /
  // previous file at the ends), `l` line numbers. Never while typing, editing, or under an overlay.
  const filesRef = useRef(files);
  filesRef.current = files;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const hunkAt = useRef(-1);
  useEffect(() => { hunkAt.current = -1; }, [selectedPath]);
  useEffect(() => {
    if (modal) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "l" && e.key !== "]" && e.key !== "[") return;
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || editingRef.current !== null) return;
      // Events from inside FileDiff's shadow root are retargeted to its host: read the real target.
      if (inEditable(e)) return;
      if (document.querySelector('[role="dialog"]') !== null) return;
      e.preventDefault();
      if (e.key === "l") { setLineNumbers((on) => !on); return; }
      const file = selectedRef.current;
      if (file === null) return;
      const step = e.key === "]" ? 1 : -1;
      const next = hunkAt.current + step;
      if (next >= 0 && next < file.hunks.length) {
        hunkAt.current = next;
        scrollToHunk(bodyRef.current, file, next);
        return;
      }
      const all = filesRef.current;
      const other = all[all.findIndex((entry) => entry.name === file.name) + step];
      if (other !== undefined) { setSelectedPath(other.name); setDraft(null); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [modal]);

  // Modal: Escape closes (a focused field takes the first Escape: it blurs); `C` opens the file composer.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!modal) return;
    const onKey = (e: KeyboardEvent): void => {
      const field = inEditable(e);
      if (e.key === "Escape") {
        if (field) { ((e.composedPath()[0] ?? e.target) as HTMLElement).blur(); return; }
        e.preventDefault();
        onCloseRef.current?.();
      } else if (e.key === "C" && !field && !e.metaKey && !e.ctrlKey) {
        const path = selectedPathRef.current;
        if (path !== null) { e.preventDefault(); setDraft({ filePath: path, line: 0, side: "new" }); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [modal]);

  // Modal: a MINIMAP bar opens the modal at that hunk: scroll once FileDiff has rendered it. FileDiff lays
  // out in passes (plain, then highlighted, annotations), so the row moves while the body grows: re-scroll
  // each tick until the body height holds steady across a tick with the row found (every 100ms, 40 tries).
  const hunkDone = useRef(false);
  useEffect(() => {
    if (!modal || initialHunk === null || initialHunk === undefined || hunkDone.current) return;
    if (selected === null || selected.name !== initialFile) return;
    let tries = 0;
    let lastHeight = -1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (): void => {
      const height = bodyRef.current?.getBoundingClientRect().height ?? 0;
      const found = scrollToHunk(bodyRef.current, selected, initialHunk);
      if (found && height === lastHeight) { hunkDone.current = true; return; }
      lastHeight = height;
      tries += 1;
      if (tries < 40) timer = setTimeout(attempt, 100);
    };
    attempt();
    return () => { if (timer !== undefined) clearTimeout(timer); };
  }, [modal, initialHunk, initialFile, selected]);

  const modalClose = modal && onClose !== undefined
    ? <Button size="sm" variant="outline" data-act="close" onClick={onClose}>esc close</Button>
    : null;

  if (payload === undefined && error === null) return <div className="p-4 text-sm text-muted-foreground">loading review…</div>;

  if (error !== null && payload === undefined) {
    return (
      <div className="flex flex-col items-start gap-2 p-4 text-sm">
        <div role="alert">{messageOf(error, "failed to load review")}</div>
        <Button size="sm" variant="outline" onClick={reload}>retry</Button>
        {modalClose}
      </div>
    );
  }

  if (payload === undefined) return null;
  if (payload.branch === null) {
    return <div className="flex flex-col items-start gap-2 p-4 text-sm"><div>no branch on {payload.id} — nothing to review</div>{modalClose}</div>;
  }
  if (payload.patch === null) {
    return (
      <div className="flex flex-wrap items-center gap-2 p-3 text-xs">
        {modalClose}
        {onOpenFile !== undefined || !modal ? <Crumbs project={project} issueId={issueId} leaf="review" /> : null}
        <Chip mono>{payload.branch} → {payload.base ?? "base"}</Chip>
        <Chip>{payload.commits.length} commits</Chip>
        <Chip>no changes against base</Chip>
      </div>
    );
  }

  const renderAnnotation = (annotation: DiffAnnotation) => {
    const meta = annotation.metadata;
    return (
      <div key="ann" className="px-2 font-sans">
        {meta.threads.map((thread) => <ThreadCard key={thread.id} thread={thread} actor={actor} api={api} />)}
        {meta.draft && draft !== null ? <DraftCard draft={draft} actor={actor} api={api} cancel={() => setDraft(null)} /> : null}
      </div>
    );
  };

  const canEdit = payload.worktree !== null && selected !== null && selected.type !== "deleted";

  const fileRow = (file: FileDiffMetadata) => {
    const status = payload.files.find((f) => f.path === file.name)?.status ?? "";
    const isSelected = file.name === selectedPath;
    return (
      <div key={file.name} className={cn("flex items-center gap-1 rounded-md px-1", isSelected && "bg-accent")} data-testid="file-row" data-selected={isSelected}>
        <button
          className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left text-xs"
          aria-current={isSelected ? "true" : undefined}
          onClick={() => {
            if (isSelected) return;
            if (dirtyRef.current) { toast("unsaved edits — save or discard first", true); return; }
            leaveEdit();
            setSelectedPath(file.name);
            setDraft(null);
          }}
        >
          <Badge variant={STATUS_TONE[String(status).charAt(0)] ?? "secondary"} className="w-5 justify-center px-0">{String(status)}</Badge>
          <span className="truncate font-mono">{file.name}</span>
        </button>
        {onOpenFile !== undefined && file.type !== "deleted" ? (
          <button className="shrink-0 text-[11px] text-muted-foreground hover:text-foreground hover:underline" title={`open ${file.name} in the artifact view`} onClick={() => onOpenFile(file.name)}>
            view file
          </button>
        ) : null}
      </div>
    );
  };

  const fileDraft = selected !== null && draft !== null && draft.line === 0 && draft.evidenceId === undefined && draft.filePath === selected.name;
  const fileThreadsBlock = selected !== null && (fileLevelThreads.length > 0 || fileDraft) ? (
    <div className="border-b border-border px-3 py-1" data-testid="file-threads">
      {fileDraft && draft !== null ? <DraftCard draft={draft} actor={actor} api={api} cancel={() => setDraft(null)} /> : null}
      {fileLevelThreads.map((thread) => <ThreadCard key={thread.id} thread={thread} actor={actor} api={api} />)}
    </div>
  ) : null;

  if (modal) {
    // The committed changeset's letter when it lists the file, else the working-tree diff's own change type.
    const status = selected === null ? "" : String(payload.files.find((f) => f.path === selected.name)?.status ?? CHANGE_LETTER[selected.type] ?? "");
    const adds = selected?.hunks.reduce((n, h) => n + h.additionLines, 0) ?? 0;
    const dels = selected?.hunks.reduce((n, h) => n + h.deletionLines, 0) ?? 0;
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-testid="diff-modal-frame">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs">
          <span className="font-mono text-muted-foreground">{issueId}</span>
          <span className="text-muted-foreground">/</span>
          <b className="font-mono">{selected?.name ?? "no file"}</b>
          {status !== "" ? <Badge variant={STATUS_TONE[status.charAt(0)] ?? "secondary"}>{status}</Badge> : null}
          <Chip><span className="text-emerald-600 dark:text-emerald-300">+{adds}</span>&nbsp;<span className="text-red-600 dark:text-red-300">−{dels}</span></Chip>
          <span className="ml-auto flex gap-2">
            <Button size="sm" variant="outline" data-act="expand" title="open the full diff view at this file" onClick={() => { if (selected !== null) onExpand?.(selected.name); }}>⤢ full view</Button>
            {modalClose}
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-auto" ref={bodyRef}>
          {selected !== null ? (
            <div className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
              <span className="font-mono">{selected.hunks[0]?.hunkSpecs ?? selected.name}</span>
              <Button size="sm" variant="outline" onClick={() => setDraft({ filePath: selected.name, line: 0, side: "new" })}>＋ comment on this file</Button>
            </div>
          ) : null}
          {fileThreadsBlock}
          {selected === null ? (
            <div className="p-4 text-sm text-muted-foreground">no changed file to show</div>
          ) : (
            <FileDiff key={selected.name} fileDiff={selected} lineAnnotations={annotations} renderAnnotation={renderAnnotation} options={diffOptions} />
          )}
          <div className="px-3 py-2 text-[11px] text-muted-foreground">click any line to comment · file-level via ＋ · comments land in the task's one store with their location</div>
        </div>
        <div className="flex items-center gap-4 border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground" data-testid="diff-modal-keys">
          <span><kbd className="rounded border border-border px-1">C</kbd> comment on the file</span>
          <span><kbd className="rounded border border-border px-1">esc</kbd> close</span>
          <span className="ml-auto">⤢ full view — file · line</span>
        </div>
      </div>
    );
  }

  return (
    <div className={cn("flex min-w-0 flex-col", embedded === true ? "" : "h-screen")} data-testid="diff-page">
      <div className="flex flex-wrap items-center gap-3 border-b border-border bg-muted px-3 py-2 text-xs">
        {embedded === true ? <span className="font-semibold">review</span> : <Crumbs project={project} issueId={issueId} leaf="review" />}
        <span className="flex flex-wrap items-center gap-1.5">
          <Chip mono>{payload.branch} → {payload.base ?? "base"}</Chip>
          <Chip><span className="text-emerald-600 dark:text-emerald-300">+{payload.counts.additions}</span>&nbsp;<span className="text-red-600 dark:text-red-300">−{payload.counts.deletions}</span></Chip>
          <Chip>{payload.commits.length} commits</Chip>
          {payload.worktree !== null ? <Chip mono>wt {payload.worktree.split("/").pop()}</Chip> : null}
        </span>
        <ReviewHeader list={list} sending={sender.sending} onSend={() => void sender.send()} />
        {editing !== null ? (
          <span className="flex items-center gap-1.5">
            <Chip mono>editing {editing.path}{dirty ? " ●" : ""}</Chip>
            <Button size="sm" variant="outline" disabled={!dirty} onClick={() => void save()}>save</Button>
            <Button size="sm" variant="outline" onClick={() => {
              if (!dirtyRef.current) { discard(); return; }
              if (discardArmed) discard(); else setDiscardArmed(true);
            }}>{discardArmed ? "discard?" : "done"}</Button>
            {saveState !== null ? <Chip data-testid="save-state">{saveState}</Chip> : null}
          </span>
        ) : canEdit ? (
          <span className="flex items-center gap-1.5">
            <Button size="sm" variant="outline" title={`edit ${selected?.name ?? ""} in the worktree`} onClick={() => { if (selected !== null) void loadEdit(selected.name, true); }}>edit</Button>
            {saveState !== null ? <Chip data-testid="save-state">{saveState}</Chip> : null}
          </span>
        ) : null}
      </div>
      <SentPanel sent={sender.sent} onClear={sender.clear} />
      <div className="flex min-h-0 flex-1">
        <div className="w-64 shrink-0 overflow-auto border-r border-border p-2">
          <div className="px-1 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Files<span className="ml-1 font-normal">· {files.length}</span></div>
          {files.map(fileRow)}
          <div className="px-1 pt-3 text-[11px] text-muted-foreground">click a line to comment · threads persist on the task · <kbd className="rounded border border-border px-1">[</kbd> <kbd className="rounded border border-border px-1">]</kbd> hunks · <kbd className="rounded border border-border px-1">l</kbd> line numbers</div>
        </div>
        <div
          className="min-w-0 flex-1 overflow-auto"
          ref={bodyRef}
          onKeyDown={(e) => {
            if (editingRef.current !== null && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
              e.preventDefault();
              if (dirtyRef.current) void save();
            }
          }}
        >
          {selected !== null ? (
            <div className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
              <span className="font-mono">{selected.name}</span>
              <Button size="sm" variant="outline" onClick={() => setDraft({ filePath: selected.name, line: 0, side: "new" })}>＋ comment on file</Button>
            </div>
          ) : null}
          {fileThreadsBlock}
          <EditProvider createEditor={(options) => new Editor(options)}>
            {selected === null ? (
              <div className="p-4 text-sm text-muted-foreground">no file selected</div>
            ) : editing !== null && editing.path === selected.name ? (
              <FileDiff key={`edit:${editing.path}:${editing.gen}`} fileDiff={editing.fileDiff} edit editorOptions={editorOptions} lineAnnotations={annotations} renderAnnotation={renderAnnotation} options={diffOptions} />
            ) : (
              <FileDiff key={selected.name} fileDiff={selected} lineAnnotations={annotations} renderAnnotation={renderAnnotation} options={diffOptions} />
            )}
          </EditProvider>
        </div>
      </div>
    </div>
  );
};
