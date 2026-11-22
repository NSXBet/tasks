import type { FileDiffMetadata } from "@pierre/diffs";
import type { ReviewSide, ReviewStatus, ReviewThread } from "./types";

export const messageOf = (cause: unknown, fallback: string): string => (cause instanceof Error ? cause.message : fallback);

export const age = (iso: string): string => {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
};

export const fmtSize = (n: number): string => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** @pierre annotation side from the thread side ("old" deletes, "new" adds). */
export const sideToAnnotation = (side: ReviewSide): "deletions" | "additions" => (side === "old" ? "deletions" : "additions");
export const annotationToSide = (side: "deletions" | "additions"): ReviewSide => (side === "deletions" ? "old" : "new");

/** A thread's stored lifecycle status (pre-lifecycle records fall back to `resolved`). */
export const threadStatus = (thread: ReviewThread): ReviewStatus => thread.status ?? (thread.resolved ? "resolved" : "open");

/** Open-vs-settled counts: open + sent are open, resolved is a tick, dismissed settles. */
export const threadCounts = (threads: readonly ReviewThread[]): { open: number; resolved: number } => {
  let open = 0;
  let resolved = 0;
  for (const thread of threads) {
    const status = threadStatus(thread);
    if (status === "open" || status === "sent") open += 1;
    else if (status === "resolved") resolved += 1;
  }
  return { open, resolved };
};

/** A stored comment body without its `[review <loc>]` / `[review reply]` prefix (the card already shows the location). */
export const displayBody = (body: string): string => body.replace(/^\[review [^\]]*\]\s*/, "");

/** FNV-1a over text: a cheap content key (highlight caches), not a security hash. */
export const patchHash = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
};

/** Every element matching `selector` under `root`, descending into open shadow roots (FileDiff renders in one). */
export const queryDeep = (root: ParentNode, selector: string): Element[] => {
  const found = [...root.querySelectorAll(selector)];
  for (const el of root.querySelectorAll("*")) if (el.shadowRoot !== null) found.push(...queryDeep(el.shadowRoot, selector));
  return found;
};

/**
 * Scrolls hunk `index` of `file` into view inside `container`. Rendered lines carry
 * `data-line-index="<unified>,<split>"`, so the hunk's first row has `unifiedLineStart` as its unified index.
 * False until FileDiff has rendered it.
 */
export const scrollToHunk = (container: HTMLElement | null, file: FileDiffMetadata, index: number): boolean => {
  const hunk = file.hunks[index];
  if (container === null || hunk === undefined) return false;
  const first = queryDeep(container, `[data-line-index^="${hunk.unifiedLineStart},"]`)[0];
  if (first === undefined) return false;
  first.scrollIntoView({ block: "center" });
  return true;
};

/** @pierre change type to the status letter the CHANGES rail shows. */
export const CHANGE_LETTER: Record<string, string> = { change: "M", "rename-pure": "R", "rename-changed": "R", new: "A", deleted: "D" };

/** Threads pinned to one evidence item (`evidenceId`, or the stored `evidence:<id>` location). */
export const evidenceThreadsOf = (threads: readonly ReviewThread[], id: string): ReviewThread[] =>
  threads.filter((thread) => thread.evidenceId === id || thread.filePath === `evidence:${id}`);

/** True when the key event came from a text field or editable element (reads the real target through shadow roots). */
export const inEditable = (e: Event): boolean => {
  const target = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
  return target !== null && target.nodeType === 1 && (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable);
};
