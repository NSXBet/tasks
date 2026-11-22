import { useRef } from "react";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import { HUNK_DIFF_THEME_NAMES, HunkDiffView, HunkFileNav, type HunkDiffLineMouse } from "@tasks/review/opentui";
import { CHANGE_PATH, type AnnotationKind } from "@tasks/review/annotate";
import {
  changeNote, diffLines, edgeLine, fileNote, hunkStart, indexOfLine, isDiffNote, lineNote, moveCursor, numberOn, placeDiffNote, selectHunk, selectionOf, settle, switchSide,
  type DiffLine, type ReviewCursor,
} from "../review/lines.js";
import { HunkEditBuffer } from "./hunkEdit.js";
import { navWidth as shellNavWidth, useApp, type ReviewState } from "./context.js";
import type { RouteEntry } from "./routes.js";
import { colors } from "../theme.js";
import { truncate } from "../format.js";
import { reviewThreadCounts, type ReviewThread } from "@tasks/review";
import { commentStatusBadge, reviewHeaderLabel, sendableCount } from "@tasks/review/lifecycle";
import { threadLocation } from "@tasks/review/taskview";
import { isBlobAttachment, type Issue, type IssueBlobAttachment } from "@tasks/domain";
import type { HunkDiffFile } from "@tasks/review/opentui";

/**
 * The live diff review page: the vendored hunk component over the task's
 * tk-derived diff (worktree against the pinned base). The session is live —
 * commits and edits in the worktree re-render it — editable (`e` writes the
 * selected hunk back to the worktree file), and commentable: threads are
 * anchored to hunks and persisted on the task record that `tk show` reads.
 * The keys are hunk's own (`]`/`[` hunk, `.`/`,` file, `1`/`2` layout,
 * `c`/`E`/`R` notes, `s`/`l`/`a`/`t`/`z` view, `/` search, `v`/`y` select
 * and copy, `q` quit); see the map above `useReviewKeys`. The same workbench
 * and keys are the task view's Diff tab (`DiffTab`, R72 / R85): one module,
 * two homes besides the modal.
 */

/** Key bar: line 1 is the spec bar minus `r refresh` (D-02); line 2 the tk extras. */
const keysLines: readonly string[] = [
  "q quit  c note  ]/[ hunk  ./, file  1/2 layout  s files  l line numbers  z context  / search  v select  y copy  a notes  t theme  ? help",
  "R reply  E edit note  e edit hunk  x ✓ done · D ✕ remove · S send to agent  J/K note  o open as file  esc back",
  "i line cursor (h/l side  v/V select  a good  c comment  d delete  y copy  x clear  E send  R resend)  C file note  N change note  m viewed",
];

const fileGlyph = (isBinary: boolean): string => (isBinary ? "B" : "+");

const statsLine = (source: { additions: number; deletions: number; branch: string | null; base: string | null }): string =>
  `${source.branch ?? "(no branch)"} ← ${source.base === null ? "(no base)" : shortRev(source.base)} · +${source.additions} −${source.deletions}`;

/** A full 40/64-hex object id shortened to 12 chars; refs and short ids pass through. */
const shortRev = (rev: string): string => (/^[0-9a-f]{40,64}$/.test(rev) ? rev.slice(0, 12) : rev);

/** Threads at one location (a file path or `evidence:<id>`), in stored order. */
export const locationThreads = (threads: readonly ReviewThread[], location: string | null): readonly ReviewThread[] =>
  location === null ? [] : threads.filter((thread) => threadLocation(thread) === location);

/** The task's evidence entries (blob attachments), in attach order — the task view's Evidence tab (R74, R84). */
export const reviewEvidence = (issue: Issue | null | undefined): readonly IssueBlobAttachment[] =>
  issue === null || issue === undefined ? [] : issue.attachments.filter(isBlobAttachment);

/**
 * What the review selection points at: the changed file at `fileIndex`.
 * `location` is its thread location (`threadLocation`). Evidence is not part
 * of the diff flow (R74) — it lives in the task view's Evidence tab.
 */
export interface ReviewTarget { readonly kind: "file"; readonly file: HunkDiffFile; readonly location: string }

export const reviewTarget = (review: ReviewState): ReviewTarget | null => {
  const file = (review.source?.files ?? [])[review.fileIndex];
  return file === undefined ? null : { kind: "file", file, location: file.path ?? "" };
};

/**
 * The threads the notes rail lists for a file: the file's own and the notes on
 * the whole change (`tk:change`), which belong to no file.
 */
export const railThreads = (threads: readonly ReviewThread[], location: string | null): readonly ReviewThread[] =>
  location === null ? [] : [...locationThreads(threads, location), ...locationThreads(threads, CHANGE_PATH)];

/** Open + sent threads at a location (the `💬 N` count). */
export const liveCount = (threads: readonly ReviewThread[], location: string): number =>
  locationThreads(threads, location).filter((thread) => thread.status === "open" || thread.status === "sent").length;

/** Row colour by stored status: green resolved, dim dismissed, plain otherwise. */
const threadColor = (thread: ReviewThread): string =>
  thread.status === "resolved" ? colors.green : thread.status === "dismissed" ? colors.dim : colors.text;

/**
 * The rail header over ALL of the task's comments (not just the file's):
 * `COMMENTS · N open · K ✓`, `COMMENTS · All resolved`, or `COMMENTS · no comments`,
 * plus `S send N to agent` (null when nothing is open) so the pending batch size
 * is visible. The send hint gets its own rail row: beside the header it would
 * not fit the rail's width.
 */
export const commentsHeader = (threads: readonly ReviewThread[]): { readonly text: string; readonly send: string | null; readonly allResolved: boolean } => {
  const counts = reviewThreadCounts(threads);
  const allResolved = counts.total > 0 && counts.unresolved === 0;
  const sendable = sendableCount(counts);
  return { text: `COMMENTS · ${reviewHeaderLabel({ counts, allResolved })}`, send: sendable > 0 ? `S send ${sendable} to agent` : null, allResolved };
};

/** The live-watch line under the full-page workbench (spec §3), followed by a green `●`. */
export const WATCHING_LINE = "watching worktree — re-derives as commits land";

/** Thread rail width in columns; the diff body gets what is left. */
const RAIL_WIDTH = 36;

/** Full-page file nav width in columns (fixed: hunk's nav box is `width: 100%` and would otherwise grow). */
const NAV_WIDTH = 34;


/**
 * A stored review comment body without its `[review <loc>]` / `[review reply]`
 * storage prefix — the rail already shows the location on the thread line.
 */
const displayBody = (body: string): string => body.replace(/^\[review [^\]]*\]\s*/, "");

const KIND_GLYPH: Record<AnnotationKind, string> = { comment: "✎", looks_good: "✓", delete: "✗" };

/** The kind glyph of a note on the diff; empty for plain threads. */
const noteTag = (thread: ReviewThread): string => (isDiffNote(thread) && thread.anchor !== undefined ? `${KIND_GLYPH[thread.anchor.kind]} ` : "");

const ThreadList = ({ threads, all, sel, width = RAIL_WIDTH }: { threads: readonly ReviewThread[]; all: readonly ReviewThread[]; sel: number; width?: number }) => {
  const header = commentsHeader(all);
  const headerRow = (
    <box style={{ flexDirection: "column" }}>
      <text fg={header.allResolved ? colors.green : colors.dim} content={truncate(header.text, width - 2)} />
      {header.send === null ? null : <text fg={colors.accent} content={truncate(header.send, width - 2)} />}
    </box>
  );
  if (threads.length === 0) {
    return (
      <box style={{ flexDirection: "column" }}>
        {headerRow}
        <text fg={colors.dim} content="no threads — press c on a hunk to start one" />
      </box>
    );
  }
  return (
    <box style={{ flexDirection: "column" }}>
      {headerRow}
      {threads.map((thread, index) => (
        <box key={thread.id} style={{ flexDirection: "column" }}>
          <text
            fg={index === sel ? colors.borderFocus : threadColor(thread)}
            content={truncate(`${index === sel ? "▸" : " "} ${commentStatusBadge(thread.status)} ${noteTag(thread)}${thread.filePath === CHANGE_PATH ? "whole change" : thread.filePath}${thread.line !== undefined ? `:${thread.line}${thread.endLine !== undefined ? `-${thread.endLine}` : ""}` : ""}${isDiffNote(thread) && thread.line !== undefined ? ` ${thread.side ?? "new"}` : ""}`, width - 2)}
          />
          {thread.comments.map((comment) => (
            <text key={comment.id} fg={colors.text} content={truncate(`   ${comment.author}: ${displayBody(comment.body)}`, width - 2)} />
          ))}
        </box>
      ))}
    </box>
  );
};

/** Narrowest diff body the in-place workbench keeps before it drops a side pane. */
const EMBEDDED_BODY_MIN = 60;

/**
 * The review workbench: file nav + diff body + thread rail. `width` is set by
 * the task view's Diff tab (R85): the same full diff rendered in a column of
 * that many cells instead of the whole terminal. There the notes rail, then
 * the file nav, drop out while the body would fall under `EMBEDDED_BODY_MIN`,
 * and a `file i/n · <path>` line names the file the hidden nav would mark.
 */
export const Workbench = ({ compact, width }: { compact: boolean; width?: number }) => {
  const { state, actions } = useApp();
  const review = state.review;
  const { width: termWidth } = useTerminalDimensions();
  const dragAnchor = useRef<number | null>(null);
  if (review === null || review.source === null) {
    return (
      <box style={{ paddingLeft: 1, paddingTop: 1, flexDirection: "column" }}>
        <text fg={colors.dim} content={review?.loading ?? false ? "resolving review source…" : "no review open — open a task and press v, or tk://diff/<id>"} />
      </box>
    );
  }
  const { source } = review;
  if (source.error !== null) {
    return (
      <box style={{ paddingLeft: 1, paddingTop: 1, flexDirection: "column" }}>
        <text fg={colors.red} content={truncate(`review: ${source.error}`, Math.max(1, termWidth - 2))} />
      </box>
    );
  }
  if (source.empty === "no-branch") {
    return (
      <box style={{ paddingLeft: 1, paddingTop: 1, flexDirection: "column" }}>
        <text fg={colors.dim} content={truncate(`no branch yet — run tk work ${source.issueId}`, Math.max(1, termWidth - 2))} />
        <text fg={colors.accent} content={truncate(`  tk work ${source.issueId}`, Math.max(1, termWidth - 2))} />
      </box>
    );
  }
  const target = reviewTarget(review);
  const file = target?.file ?? null;
  const threads = railThreads(review.threads, target?.location ?? null);
  const lines = file === null ? [] : diffLines(file);
  const cursor = review.cursor === null ? null : settle(lines, review.cursor);
  const picked = cursor === null ? null : selectionOf(lines, cursor);
  const onLineMouse = (event: HunkDiffLineMouse): void => {
    const index = indexOfLine(lines, event.side, event.line);
    if (index < 0) return;
    if (event.phase === "down") {
      dragAnchor.current = index;
      actions.setReviewCursor({ side: event.side, index, anchor: null });
      actions.setReviewHunk(lines[index]!.hunk);
    } else if (dragAnchor.current !== null) {
      const from = dragAnchor.current;
      // Dragging along one side selects; a click (up where it went down) leaves just the cursor.
      actions.setReviewCursor({ side: event.side, index, anchor: event.phase === "up" && index === from ? null : from });
      if (event.phase === "up") dragAnchor.current = null;
    }
  };
  const navWidth = compact ? Math.min(28, Math.floor(termWidth / 4)) : NAV_WIDTH;
  const embedded = !compact && width !== undefined;
  const room = embedded ? width : termWidth - shellNavWidth(state);
  const showRail = !compact && review.showNotes && (!embedded || room - RAIL_WIDTH >= EMBEDDED_BODY_MIN);
  const showNav = compact || (review.showFiles && (!embedded || room - (showRail ? RAIL_WIDTH : 0) - NAV_WIDTH >= EMBEDDED_BODY_MIN));
  const theme = review.theme ?? undefined;
  // The body width must match the columns actually left over: an over-wide
  // body clips unified lines and word-wraps split's new side out of its row.
  // Hidden panes (`s` files, `a` notes) hand their columns to the body.
  const bodyWidth = compact
    ? termWidth - 32
    : room - (showNav ? NAV_WIDTH : 0) - 1 - (showRail ? RAIL_WIDTH : 0);
  const viewedCount = review.viewed.length;
  const selection = review.selection === null ? null : {
    from: Math.min(review.selection.anchor, review.hunkIndex ?? review.selection.anchor),
    to: Math.max(review.selection.anchor, review.hunkIndex ?? review.selection.anchor),
  };
  return (
    <box style={{ flexDirection: "row", flexGrow: 1 }}>
      {showNav ? (
        <box style={{ width: navWidth, flexShrink: 0, flexDirection: "column" }}>
          <HunkFileNav
            files={[...source.files]}
            selectedFileId={file?.id ?? undefined}
            width={navWidth}
            theme={theme}
            onSelectFile={(fileId: string) => {
              const index = source.files.findIndex((candidate) => candidate.id === fileId);
              if (index >= 0) actions.setReviewFile(index);
            }}
          />
        </box>
      ) : null}
      <box style={{ flexDirection: "column", flexGrow: 1, paddingLeft: 1 }}>
        <text
          style={{ height: 1, flexShrink: 0 }}
          fg={colors.dim}
          content={truncate(`${statsLine({ additions: source.additions, deletions: source.deletions, branch: source.branch, base: source.base })}${selection === null ? "" : ` · selecting hunks ${selection.from + 1}–${selection.to + 1}`}${cursor === null ? "" : ` · ${picked === null ? "line" : picked.indexes.length > 1 ? `${picked.indexes.length} lines` : "line"} ${picked === null ? "" : `${picked.side} ${picked.from}${picked.to > picked.from ? `–${picked.to}` : ""}`}`}${viewedCount === 0 ? "" : ` · ${file !== null && review.viewed.includes(file.path ?? "") ? "✓ viewed" : "viewed"} ${viewedCount}/${source.files.length}`}`, Math.max(1, bodyWidth))}
        />
        {embedded && !showNav && file !== null ? (
          <text style={{ height: 1, flexShrink: 0 }} fg={colors.text} content={truncate(`file ${review.fileIndex + 1}/${source.files.length} · ${file.path ?? ""}`, Math.max(1, bodyWidth))} />
        ) : null}
        <box style={{ flexGrow: 1 }}>
          {file === null ? (
            <text key="no-files" fg={colors.dim} content="no changed files" />
          ) : (
            <HunkDiffView
              key="diff"
              diff={file}
              width={Math.max(20, bodyWidth)}
              canonicalLayout={review.layout}
              selectedHunkIndex={review.hunkIndex ?? undefined}
              showLineNumbers={review.showLineNumbers}
              theme={theme}
              highlight={true}
              {...(compact || cursor === null ? {} : {
                lineCursor: { side: cursor.side, line: numberOn(lines[cursor.index]!, cursor.side)! },
                lineSelection: cursor.anchor === null || picked === null ? null : { side: picked.side, from: picked.from, to: picked.to },
              })}
              {...(compact ? {} : { onLineMouse })}
            />
          )}
        </box>
        {!compact && review.edit !== null ? <HunkEditBuffer /> : null}
      </box>
      {showRail ? (
        <box style={{ width: RAIL_WIDTH, flexShrink: 0, flexDirection: "column", paddingLeft: 1 }}>
          <ThreadList threads={threads} all={review.threads} sel={review.threadIndex} />
        </box>
      ) : null}
    </box>
  );
};

/**
 * The app-shell view-switch keys the review views (diff, artifact) take over,
 * because hunk binds them: `1`/`2` unified/split layout, `g` first hunk, and
 * `i` (the line cursor; Insights stays on `4`).
 * `b` stays a view switch — hunk's page-up isn't adopted.
 */
export const HUNK_SHELL_KEYS: ReadonlySet<string> = new Set(["1", "2", "g", "i"]);

/*
 * Review key map — hunk's own defaults (hunk 0.24.1 command table), plus tk
 * aliases that don't collide with a hunk default:
 *
 *   ]  [   review.nextHunk / previousHunk (within the file)
 *   .  ,   review.nextFile / previousFile (clamped; files only — evidence is the
 *          task view's Evidence tab, R74)
 *   1  2   view.layoutUnified / layoutSplit        (`0` auto: no auto layout here)
 *   g  G   review.jumpToTop / jumpToBottom         (first / last hunk)
 *   c      review.startNote (also in the compact modal)
 *   C      compact modal: a whole-file note (no line)
 *   f      compact modal: ⤢ expand to the full diff view (same file and hunk)
 *   E      review.editActiveNote
 *   R      review.replyToActiveNote
 *   q      app.quit                                (`?` app.toggleHelp is global)
 *   e      review.editSelectedFile → tk: in-view hunk edit (SC-3)
 *   j  k   tk alias: step the hunk selection inside the file
 *   p      tk alias: split
 *   x      tk: ✓ done (resolved; again: reopen)
 *   D      tk: ✕ remove (dismissed; again: reopen)
 *   S      tk: send every open comment to the agent (one batch)
 *   J  K   tk: next / previous thread
 *   o      tk: open the selected file in the artifact view (D-05)
 *
 * Full page only, the rest of the spec bar (TUI adaptations noted):
 *   s      view.toggleFilesPane                    (hide the file nav)
 *   l      view.toggleLineNumbers
 *   a      view.toggleAgentNotes → the notes (thread) rail
 *   t      view.openThemeSelector → cycle HUNK_DIFF_THEME_NAMES (no popup)
 *   z      review.toggleHunkGap → whole-diff context toggle (re-derived at
 *          ±EXPANDED_CONTEXT_LINES; the vendored view has no per-hunk gap)
 *   /      file search (hunk's review filter has no default key)
 *   v  y   review.startVisualSelection / copySelection → hunk-granular range,
 *          copied through OSC 52 (no line cursor here); esc clears it
 *
 * Deliberately unbound: `r` (hunk app.refresh — D-02: live re-render, no
 * refresh key), `u` (hunk halfPageUp — the old tk unified alias collided).
 * `s` stays lowercase for the files pane; `S` is the send.
 */
export const useReviewKeys = (compact: boolean): void => {
  const { state, actions } = useApp();
  const renderer = useRenderer();
  useKeyboard((key) => {
    const review = state.review;
    // The open composer, help and palette own the keyboard: typed text must not fire review keys.
    if (review === null || review.edit !== null || state.composer.mode !== "closed" || state.helpOpen || state.paletteOpen) return;
    const files = review.source?.files ?? [];
    const total = files.length;
    const target = reviewTarget(review);
    const file = target?.file ?? null;
    const hunkCount = file?.metadata.hunks.length ?? 0;
    const threads = railThreads(review.threads, target?.location ?? null);
    const lines = file === null ? [] : diffLines(file);
    const cursor = review.cursor === null || compact ? null : settle(lines, review.cursor);
    /** Move the line cursor and keep the hunk selection on its hunk. */
    const putCursor = (next: ReviewCursor): void => {
      actions.setReviewCursor(next);
      const hunk = lines[next.index]?.hunk;
      if (hunk !== undefined && hunk !== review.hunkIndex) actions.setReviewHunk(hunk);
    };
    /** A note of `kind` on the selected lines: a / d at once, c asks for the text. */
    const noteLines = (kind: AnnotationKind): void => {
      if (cursor === null || file === null) return;
      const picked = selectionOf(lines, cursor);
      if (picked === null) { actions.notify("no line here"); return; }
      const { body: _body, ...note } = lineNote(file.path ?? "", picked, kind, "");
      if (kind === "comment") actions.openDiffNoteComposer(note);
      else { void actions.createNote(review.issueId, { ...note, body: lineNote(file.path ?? "", picked, kind, "").body }); actions.setReviewCursor({ ...cursor, anchor: null }); }
    };
    const diffNotes = review.threads.filter((thread) => isDiffNote(thread) && (thread.status === "open" || thread.status === "sent"));
    if (cursor !== null && file !== null) {
      const name = key.name;
      const seq = key.sequence;
      const half = 10;
      const handled = ((): boolean => {
        if (name === "escape") { actions.setReviewCursor(cursor.anchor !== null ? { ...cursor, anchor: null } : null); return true; }
        if (name === "j" || name === "down") { putCursor(moveCursor(lines, cursor, 1)); return true; }
        if (name === "k" || name === "up") { putCursor(moveCursor(lines, cursor, -1)); return true; }
        if (key.ctrl && name === "d") { putCursor(moveCursor(lines, cursor, half)); return true; }
        if (key.ctrl && name === "u") { putCursor(moveCursor(lines, cursor, -half)); return true; }
        if (name === "h" || name === "left" || name === "l" || name === "right") { putCursor(switchSide(lines, cursor)); return true; }
        if (seq === "g" || seq === "G") { putCursor(edgeLine(lines, cursor, seq === "G")); return true; }
        if (seq === "]" || seq === "[") {
          const current = lines[cursor.index]?.hunk ?? 0;
          const next = hunkStart(lines, Math.max(0, Math.min(hunkCount - 1, current + (seq === "]" ? 1 : -1))), cursor.side);
          if (next !== null) putCursor(next);
          return true;
        }
        if (seq === "v") { actions.setReviewCursor({ ...cursor, anchor: cursor.anchor === null ? cursor.index : null }); return true; }
        if (seq === "V") { actions.setReviewCursor(selectHunk(lines, cursor)); return true; }
        if (seq === "a") { noteLines("looks_good"); return true; }
        if (seq === "c") { noteLines("comment"); return true; }
        if (seq === "d") { noteLines("delete"); return true; }
        if (seq === "y") {
          const picked = selectionOf(lines, cursor);
          if (picked === null) { actions.notify("nothing to copy"); return true; }
          actions.notify(renderer.copyToClipboardOSC52(picked.text) ? `copied ${picked.indexes.length} line${picked.indexes.length === 1 ? "" : "s"}` : "clipboard unavailable");
          actions.setReviewCursor({ ...cursor, anchor: null });
          return true;
        }
        if (seq === "x") {
          const picked = selectionOf(lines, cursor);
          const ids = picked === null ? [] : review.threads
            .filter((thread) => isDiffNote(thread) && thread.filePath === file.path && thread.line !== undefined && (thread.status === "open" || thread.status === "sent"))
            .filter((thread) => (thread.side ?? "new") === picked.side)
            .filter((thread) => { const range = placeDiffNote(lines, thread).range; return range !== null && range.from <= picked.to && range.to >= picked.from; })
            .map((thread) => thread.id);
          if (ids.length === 0) actions.notify("no notes on these lines");
          else void actions.removeNotes(review.issueId, ids);
          return true;
        }
        if (seq === "E" || seq === "R") {
          const ids = (seq === "E" ? diffNotes.filter((thread) => thread.status === "open") : diffNotes).map((thread) => thread.id);
          if (ids.length === 0) actions.notify(seq === "E" ? "nothing new to send" : "no notes to send");
          else void actions.sendNotes(review.issueId, ids, seq === "R");
          return true;
        }
        if (seq === "A") { actions.setReviewView({ showNotes: !review.showNotes }); return true; }
        return false;
      })();
      if (handled) return;
    }
    const stepHunk = (): void => {
      if (hunkCount === 0 || (review.hunkIndex !== null && review.hunkIndex + 1 >= hunkCount)) return;
      actions.setReviewHunk(review.hunkIndex === null ? 0 : review.hunkIndex + 1);
    };
    const prevHunk = (): void => {
      if (review.hunkIndex !== null) actions.setReviewHunk(review.hunkIndex === 0 ? null : review.hunkIndex - 1);
    };
    switch (key.sequence) {
      case "]": stepHunk(); break;
      case "[": prevHunk(); break;
      case "j": stepHunk(); break;
      case "k": prevHunk(); break;
      case ".": actions.setReviewFile(Math.max(0, Math.min(Math.max(1, total) - 1, review.fileIndex + 1))); break;
      case ",": actions.setReviewFile(Math.max(0, review.fileIndex - 1)); break;
      case "g": actions.setReviewHunk(hunkCount > 0 ? 0 : null); break;
      case "G": actions.setReviewHunk(hunkCount > 0 ? hunkCount - 1 : null); break;
      case "1": actions.setReviewLayout("unified"); break;
      case "2": case "p": actions.setReviewLayout("split"); break;
      // `c` notes the selected hunk's line; the compact modal takes it too (04-04 deferral).
      case "c": actions.openReviewComposer("comment"); break;
      case "C": if (compact) actions.openReviewComposer("file"); else if (file !== null) actions.openDiffNoteComposer({ filePath: file.path ?? "", side: "new", anchor: fileNote(file.path ?? "", "comment", "").anchor }); break;
      case "N": if (!compact) actions.openDiffNoteComposer({ filePath: CHANGE_PATH, side: "new", anchor: changeNote("comment", "").anchor }); break;
      case "m": if (!compact && file?.path !== undefined) actions.toggleReviewViewed(file.path); break;
      case "i": if (!compact && file !== null) {
        const start = hunkStart(lines, review.hunkIndex ?? 0, "new");
        if (start !== null) { actions.setReviewCursor(start); actions.setReviewHunk(lines[start.index]!.hunk); } else actions.notify("no lines to select");
      } break;
      case "f": if (compact) { actions.closeDiffModal(); actions.setView("diff"); } break;
      case "R": if (!compact) actions.openReviewComposer("reply"); break;
      case "E": if (!compact) actions.openReviewComposer("edit"); break;
      case "e": if (!compact) void actions.openHunkEdit(); break;
      case "x": if (!compact) void actions.setReviewThreadStatus("done"); break;
      case "D": if (!compact) void actions.setReviewThreadStatus("remove"); break;
      case "S": if (!compact) void actions.sendReviewComments(); break;
      case "J": if (!compact) actions.setReviewThread(Math.min(threads.length - 1, review.threadIndex + 1)); break;
      case "K": if (!compact) actions.setReviewThread(Math.max(0, review.threadIndex - 1)); break;
      case "q": if (!compact) actions.quit(); break;
      // D-05: the selected file (not a deleted one) opens in the artifact view.
      case "o": if (!compact) {
        if (file !== null && file.metadata.type !== "deleted" && file.path !== undefined && file.path !== "") actions.openArtifact({ kind: "file", path: file.path });
        else if (file !== null) actions.notify("deleted file — nothing to open");
      } break;
      case "s": if (!compact) actions.setReviewView({ showFiles: !review.showFiles }); break;
      case "l": if (!compact) actions.setReviewView({ showLineNumbers: !review.showLineNumbers }); break;
      case "a": if (!compact) actions.setReviewView({ showNotes: !review.showNotes }); break;
      case "t": if (!compact) {
        const current = review.theme === null ? -1 : HUNK_DIFF_THEME_NAMES.indexOf(review.theme);
        const theme = HUNK_DIFF_THEME_NAMES[(current + 1) % HUNK_DIFF_THEME_NAMES.length]!;
        actions.setReviewView({ theme });
        actions.notify(`theme ${theme}`);
      } break;
      case "z": if (!compact) void actions.toggleReviewContext(); break;
      case "/": if (!compact) actions.openComposer("review-search", review.issueId, review.search); break;
      case "v": if (!compact) {
        if (review.selection !== null) actions.setReviewSelection(null);
        else if (hunkCount > 0) {
          if (review.hunkIndex === null) actions.setReviewHunk(0);
          actions.setReviewSelection(review.hunkIndex ?? 0);
        }
      } break;
      case "y": if (!compact) actions.copyReviewSelection((text) => renderer.copyToClipboardOSC52(text)); break;
      default:
        if (key.name === "escape" && !compact && review.selection !== null) actions.setReviewSelection(null);
        break;
    }
  });
};

/**
 * Packs one key-bar line into rows of at most `width` columns, breaking only
 * at its two-space key separators, so a narrow terminal wraps keys instead of
 * clipping them. A single key wider than `width` is truncated.
 */
export const wrapKeyLine = (line: string, width: number): readonly string[] => {
  const rows: string[] = [];
  let row = "";
  for (const key of line.split("  ")) {
    if (row !== "" && row.length + 2 + key.length > width) { rows.push(row); row = ""; }
    row = row === "" ? key : `${row}  ${key}`;
  }
  if (row !== "") rows.push(row);
  return rows.map((entry) => truncate(entry, Math.max(1, width)));
};

/**
 * Dim key hint bar under a full-page review: each line is one height-1 row
 * when it fits beside the shell's nav rail, else it wraps at key separators.
 */
export const ReviewKeybar = ({ lines }: { lines: readonly string[] }) => {
  const { width: termWidth } = useTerminalDimensions();
  const { state } = useApp();
  const rows = lines.flatMap((line) => wrapKeyLine(line, termWidth - shellNavWidth(state) - 2));
  return (
    <box style={{ flexDirection: "column", flexShrink: 0, paddingLeft: 1 }}>
      {rows.map((row, index) => (
        <box key={`${index}:${row}`} style={{ height: 1 }}>
          <text fg={colors.dim} content={row} />
        </box>
      ))}
    </box>
  );
};

/**
 * `watching worktree — re-derives as commits land ●` — exactly while a live
 * watch controller runs for a usable source; nothing otherwise (never lies).
 */
const WatchingIndicator = () => {
  const { state } = useApp();
  const review = state.review;
  if (review?.watching !== true || review.source === null || review.source.error !== null || review.source.empty !== null) return null;
  return (
    <box style={{ height: 1, flexShrink: 0, flexDirection: "row", paddingLeft: 1 }}>
      <text fg={colors.dim} content={`${WATCHING_LINE} `} />
      <text fg={colors.green} content="●" />
    </box>
  );
};

/** The diff rendered as a full page view over the live review session. */
export const DiffView = () => {
  useReviewKeys(false);
  return (
    <box style={{ flexDirection: "column", flexGrow: 1 }}>
      <Workbench compact={false} />
      <WatchingIndicator />
      <ReviewKeybar lines={keysLines} />
    </box>
  );
};

/** Key bar of the task view's Diff tab: the diff's own keys, which win there over the task view's. */
export const DIFF_TAB_KEYS = "]/[ hunk  ./, file  1/2 layout  l line numbers  s files  a notes  z context  / search  c note  v select  y copy  o open file";

/**
 * The task view's Diff tab (R72, R85): the full diff in place — the same
 * `Workbench` and `useReviewKeys` as the full diff view, in `width` columns.
 * Mounted only while the tab shows and no overlay owns the keyboard.
 */
export const DiffTab = ({ width, keys }: { readonly width: number; readonly keys: boolean }) => (
  <box style={{ flexDirection: "column", flexGrow: 1 }}>
    {keys ? <DiffTabKeys /> : null}
    <Workbench compact={false} width={width} />
    <WatchingIndicator />
  </box>
);

const DiffTabKeys = (): null => {
  useReviewKeys(false);
  return null;
};

/** The diff modal's right-hand header hint (D-04). */
export const MODAL_EXPAND_HINT = "f ⤢ full view · esc close";

/** The diff modal's footer key line (spec DIFF · MODAL). */
const MODAL_FOOTER = "c comment on a line · C comment on the file · j/k hunk · esc close · f ⤢ full view";

/**
 * The diff as a file-scoped modal over the current view (D-04): a centred
 * frame with `<id> / <path> [S] +a −d` and `f ⤢ full view · esc close`, the
 * selected file's diff (no file nav), that file's threads, and the key line.
 * The view behind (the task view) stays drawn; the shared Composer row
 * below stays visible so `c` / `C` comments type in place. `f` expands to
 * the full diff view on the same file and hunk; `esc` closes (ShellKeys).
 * Hunk editing (`e`) and the lifecycle keys stay full-page only.
 */
export const DiffModal = () => {
  useReviewKeys(true);
  const { state } = useApp();
  const { width: termWidth } = useTerminalDimensions();
  const review = state.review;
  const innerWidth = Math.max(20, Math.floor(termWidth * 0.84) - 4);
  const source = review?.source ?? null;
  const target = review === null ? null : reviewTarget(review);
  const stat = target === null ? null : source?.stats.find((entry) => entry.path === target.file.path) ?? null;
  const label = target === null ? "" : target.file.path ?? "";
  const counts = stat === null ? "" : ` [${stat.status}] +${stat.additions} −${stat.deletions}`;
  const head = `${review?.issueId ?? ""} / `;
  const room = Math.max(1, innerWidth - MODAL_EXPAND_HINT.length - 2);
  const threads = review === null ? [] : locationThreads(review.threads, target?.location ?? null);
  const message = review === null || source === null
    ? (review?.loading ?? false ? "resolving review source…" : "no review open — open a task and press v, or tk://diff/<id>")
    : source.error !== null ? `review: ${source.error}`
    : source.empty === "no-branch" ? `no branch yet — run tk work ${source.issueId}`
    : target === null ? "no changed files" : null;
  return (
    <box
      borderStyle="rounded"
      borderColor={colors.borderFocus}
      style={{ position: "absolute", top: 2, bottom: 4, left: "8%", width: "84%", zIndex: 50, backgroundColor: colors.panel, flexDirection: "column", paddingLeft: 1, paddingRight: 1 }}
    >
      <box style={{ flexDirection: "row", height: 1, flexShrink: 0 }}>
        <text style={{ flexGrow: 1 }}>
          <span fg={colors.dim}>{truncate(head, room)}</span>
          <span fg={colors.text}><strong>{truncate(label, Math.max(1, room - head.length - counts.length))}</strong></span>
          <span fg={colors.dim}>{counts}</span>
        </text>
        <text fg={colors.accent} content={MODAL_EXPAND_HINT} />
      </box>
      <box style={{ flexGrow: 1, flexDirection: "column", overflow: "hidden" }}>
        {message !== null || review === null ? (
          <text key="message" fg={source?.error ? colors.red : colors.dim} content={truncate(message ?? "", innerWidth)} />
        ) : target !== null ? (
          <HunkDiffView
            key="diff"
            diff={target.file}
            width={innerWidth}
            canonicalLayout={review.layout}
            selectedHunkIndex={review.hunkIndex ?? undefined}
            showLineNumbers={review.showLineNumbers}
            theme={review.theme ?? undefined}
            highlight={true}
          />
        ) : null}
      </box>
      {review !== null && message === null ? (
        <box style={{ flexDirection: "column", flexShrink: 0, maxHeight: 8, overflow: "hidden" }}>
          <ThreadList threads={threads} all={review.threads} sel={review.threadIndex} width={innerWidth} />
        </box>
      ) : null}
      <text fg={colors.dim} style={{ flexShrink: 0 }} content={truncate(MODAL_FOOTER, innerWidth)} />
    </box>
  );
};

/** Deep link `tk://diff` or `tk://diff/<id>` — the full diff review page. */
export const diffViewRoute: RouteEntry = { kind: "diff", path: ["diff", ":id?"], apply: (sink, params) => { sink.openReview(params["id"] ?? null); } };

/** Deep link `tk://diff-modal` — the diff overlay over the current view. */
export const diffModalRoute: RouteEntry = { kind: "diff-modal", path: ["diff-modal"], apply: (sink) => { sink.openDiffModal(); } };
