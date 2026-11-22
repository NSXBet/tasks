/**
 * Notes on a document: the task's review threads that carry a quote anchor
 * for this document, re-found in its current source (plannotator-tui
 * `store.rs` placement + `resolve.rs`). A note whose quote is gone is kept as
 * "outdated" (no range) — still listed, still sent.
 *
 * A surface (task description, worktree file; later the diff, last reply,
 * terminal) is just {@link AnnotateDocument}: a name for the feedback, the
 * thread placement path, and the source text.
 */
import type { ReviewThread } from "@tasks/review";
import { ANNOTATION_DEFAULT_BODY, lineSpan, makeAnchor, resolveAnchor, type AnnotationAnchor, type AnnotationKind } from "@tasks/review/annotate";
import type { DocLayout, TextRange } from "./layout.js";

/** The thread placement of a task's description (`filePath`). */
export const DESCRIPTION_PATH = "tk:description";

/** One annotatable document. Every surface plugs in through this shape. */
export interface AnnotateDocument {
  /** The task the notes land on. */
  readonly issueId: string;
  /** Thread placement (`filePath`): a repo-relative path, or {@link DESCRIPTION_PATH}. */
  readonly path: string;
  /** Shown in the header and the feedback (`# Annotations on <name>`). */
  readonly name: string;
  readonly source: string;
  /** The file's absolute path, for the gate's `target`; absent for a description. */
  readonly absPath?: string;
}

export interface PlacedNote {
  readonly thread: ReviewThread;
  readonly kind: AnnotationKind;
  readonly body: string;
  readonly quote: string;
  /** The range in the current source; null when the quote is gone (outdated). */
  readonly range: TextRange | null;
  /** Open (not yet sent) vs sent to the agent. */
  readonly pending: boolean;
}

const visible = (thread: ReviewThread): boolean => thread.status === "open" || thread.status === "sent";

/** The root comment's body without the stored `[review …] ` prefix. */
export const noteBody = (thread: ReviewThread): string => (thread.comments[0]?.body ?? "").replace(/^\[review [^\]]*\]\s*/, "");

/** This document's notes, placed in its current source, in reading order (outdated last). */
export const placeNotes = (threads: readonly ReviewThread[], path: string, layout: DocLayout): PlacedNote[] =>
  threads
    .filter((thread): thread is ReviewThread & { anchor: AnnotationAnchor } => thread.filePath === path && thread.anchor !== undefined && visible(thread))
    .map((thread) => ({
      thread,
      kind: thread.anchor.kind,
      body: noteBody(thread),
      quote: thread.anchor.quote,
      range: resolveAnchor(thread.anchor, layout.source, (index) => layout.blockOf(index)),
      pending: thread.status === "open",
    }))
    .sort((left, right) => (left.range?.start ?? Number.MAX_SAFE_INTEGER) - (right.range?.start ?? Number.MAX_SAFE_INTEGER));

/** What `review.thread.create` needs for a new note on `range`. */
export const noteInput = (doc: AnnotateDocument, layout: DocLayout, range: TextRange, kind: AnnotationKind, body: string): {
  readonly filePath: string;
  readonly line: number;
  readonly endLine?: number;
  readonly body: string;
  readonly anchor: AnnotationAnchor;
} => {
  const lines = lineSpan(doc.source, range.start, range.end);
  const block = layout.blockOf(range.start);
  const text = body.trim() !== "" ? body.trim() : kind === "comment" ? "" : ANNOTATION_DEFAULT_BODY[kind];
  return {
    filePath: doc.path,
    line: lines.line,
    ...(lines.endLine > lines.line ? { endLine: lines.endLine } : {}),
    body: text,
    anchor: makeAnchor({ source: doc.source, start: range.start, end: range.end, kind, ...(block === null ? {} : { block }), rendered: layout.renderedText(range) }),
  };
};
