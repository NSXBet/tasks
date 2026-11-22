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

/*
 * Diff feedback: notes on a change as Plannotator's code-review export
 * (plannotator-tui `crates/plannotator-tui-review/src/export.rs`, the
 * browser's `exportReviewFeedback`):
 *
 *   # Code Review Feedback
 *
 *   **Diff:** <what is reviewed>
 *
 *   ## Global comments                 (notes on the whole change)
 *   <body>
 *
 *   ## <file>                          (files sorted by path)
 *   ### File Comment                   (file notes first)
 *   <body>
 *   ### Line 12 (new)  /  ### Lines 12-14 (old)
 *   <body>
 *   **Highlighted text:**              (first 40 lines of the quote)
 *   ```...```
 *
 * Left out against Plannotator: its closing "treat the findings as
 * unverified" suffix, which the tk delivery prompt replaces with the tk
 * workflow (comments, fix, finish). `delete` notes quote their lines as
 * **Remove this:**; a `looks_good` note says so in its body.
 */

export type DiffNoteScope = "line" | "file" | "change";

export interface DiffFeedbackEntry {
  readonly kind: AnnotationKind;
  readonly scope: DiffNoteScope;
  /** Repo-relative path; empty for a note on the whole change. */
  readonly path: string;
  readonly side: "old" | "new";
  readonly line: number | null;
  readonly endLine: number | null;
  /** The annotated diff lines, joined with `\n`. */
  readonly quote: string;
  readonly body: string;
}

/** Lines of a note's code quoted as its highlighted text. */
export const DIFF_HIGHLIGHT_MAX_LINES = 40;

const escapeLine = (text: string): string => text.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** A fence longer than any backtick run inside the code (the browser's `codeFenceFor`). */
const diffFence = (code: string): string => {
  const longest = Math.max(0, ...code.split(/[^`]+/).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${code}\n${fence}`;
};

const diffBody = (entry: DiffFeedbackEntry): string => {
  const body = entry.body.trim();
  if (entry.kind === "looks_good") return body === "" ? ANNOTATION_DEFAULT_BODY.looks_good : body;
  if (entry.kind === "delete") return body === "" ? ANNOTATION_DEFAULT_BODY.delete : body;
  return body;
};

const diffLineNote = (entry: DiffFeedbackEntry): string[] => {
  const line = entry.line ?? 1;
  const last = entry.endLine ?? line;
  const out = [`### ${last > line ? `Lines ${line}-${last}` : `Line ${line}`} (${entry.side})`];
  const body = diffBody(entry);
  if (body !== "") out.push(body);
  if (entry.quote !== "") {
    const lines = entry.quote.split("\n");
    const shown = lines.slice(0, DIFF_HIGHLIGHT_MAX_LINES).join("\n");
    out.push("", entry.kind === "delete" ? "**Remove this:**" : "**Highlighted text:**", diffFence(shown));
    if (lines.length > DIFF_HIGHLIGHT_MAX_LINES) out.push(`_(${lines.length - DIFF_HIGHLIGHT_MAX_LINES} more lines not shown)_`);
  }
  return out;
};

/** The whole diff feedback, in the order Plannotator writes it. */
export const diffFeedback = (diff: string, entries: readonly DiffFeedbackEntry[]): string => {
  if (entries.length === 0) return "# Code Review\n\nNo feedback provided.";
  const out = ["# Code Review Feedback", "", `**Diff:** ${escapeLine(diff)}`, ""];
  const general = entries.filter((entry) => entry.scope === "change");
  if (general.length > 0) {
    out.push("## Global comments", "");
    for (const entry of general) out.push(diffBody(entry), "");
  }
  const paths = [...new Set(entries.filter((entry) => entry.scope !== "change").map((entry) => entry.path))].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  for (const path of paths) {
    out.push(`## ${escapeLine(path)}`, "");
    const here = entries.filter((entry) => entry.scope !== "change" && entry.path === path);
    for (const entry of here.filter((item) => item.scope === "file")) out.push("### File Comment", diffBody(entry), "");
    for (const entry of here.filter((item) => item.scope !== "file").sort((left, right) => (left.line ?? 0) - (right.line ?? 0))) out.push(...diffLineNote(entry), "");
  }
  return out.join("\n");
};
