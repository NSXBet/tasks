/**
 * Numbered feedback: notes as Markdown a coding agent reads without a schema.
 * Copied from plannotator-tui (`crates/plannotator-tui/src/export.rs`):
 *
 *   # Annotations on <name>
 *
 *   ## Annotation N (line X)            (or `(lines X–Y)`, or no label)
 *   Comment on: "<quote>"   > body
 *   Looks good: "<quote>"   [> body]
 *   Remove this:  ```quote```  > body (default "I don't want this.")
 *
 * One renderer for every path that shows feedback (the TUI preview, tests);
 * `plugins/claude/hooks/deliver.ts` carries a byte-identical copy because a
 * Claude Code plugin is installed on its own (a test pins the two together).
 */
import type { AnnotationKind } from "./anchor";

/**
 * Bodies stored for a note made without text (a review comment needs a body).
 * `looks_good`'s default is left out of the feedback; `delete`'s is
 * Plannotator's own wording.
 */
export const ANNOTATION_DEFAULT_BODY: Readonly<Record<Exclude<AnnotationKind, "comment">, string>> = {
  looks_good: "Looks good.",
  delete: "I don't want this.",
};

export interface FeedbackEntry {
  readonly kind: AnnotationKind;
  /** The annotated source text. */
  readonly quote: string;
  readonly body: string;
  /** 1-based source line span; null where lines mean nothing (the heading then has no label). */
  readonly lines: { readonly line: number; readonly endLine: number } | null;
}

/** A fence longer than any backtick run inside the text, so quoted markdown cannot escape. */
const fenced = (text: string): string => {
  const longest = Math.max(0, ...text.split(/[^`]+/).map((run) => run.length));
  const fence = "`".repeat(Math.max(2, longest) + 1);
  return `${fence}\n${text}\n${fence}\n`;
};

const singleLine = (text: string): string => text.split(/\s+/).filter((word) => word !== "").join(" ");
const quoteLines = (text: string): string => text.replace(/\n/g, "\n> ");

/** ` (line 3)`, ` (lines 3–5)`, or empty. */
export const feedbackLineLabel = (lines: FeedbackEntry["lines"]): string =>
  lines === null ? "" : lines.line === lines.endLine ? ` (line ${lines.line})` : ` (lines ${lines.line}–${lines.endLine})`;

/** One `## Annotation N` section (without the trailing blank line). */
export const feedbackEntry = (number: number, entry: FeedbackEntry): string => {
  const out = [`## Annotation ${number}${feedbackLineLabel(entry.lines)}`];
  const body = entry.body.trim();
  if (entry.kind === "delete") {
    out.push("Remove this:", fenced(entry.quote).trimEnd(), `> ${body === "" ? ANNOTATION_DEFAULT_BODY.delete : quoteLines(body)}`);
  } else if (entry.kind === "looks_good") {
    out.push(`Looks good: "${singleLine(entry.quote)}"`);
    if (body !== "" && body !== ANNOTATION_DEFAULT_BODY.looks_good) out.push(`> ${quoteLines(body)}`);
  } else {
    out.push(`Comment on: "${singleLine(entry.quote)}"`, `> ${quoteLines(body)}`);
  }
  return out.join("\n");
};

/** The whole feedback for one document, numbered in the given (document) order. */
export const annotationFeedback = (name: string, entries: readonly FeedbackEntry[]): string => {
  if (entries.length === 0) return "No annotations.";
  return `# Annotations on ${name}\n\n${entries.map((entry, index) => `${feedbackEntry(index + 1, entry)}\n\n`).join("")}`;
};
