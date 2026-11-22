/**
 * Headless snapshot (plannotator-tui `--snapshot <file> [cols rows scroll]`):
 * one frame of a document as plain text, no terminal. The same layout the
 * annotator draws; note ranges are marked under their rows (`^` comment,
 * `+` looks good, `-` delete) and an optional selection with `~`, so tests
 * and scripts can see exactly which cells a note or selection covers.
 */
import type { AnnotationAnchor, AnnotationKind } from "@tasks/review/annotate";
import { resolveAnchor } from "@tasks/review/annotate";
import { DocLayout, type TextRange } from "./layout.js";
import type { RenderCache } from "./render.js";

const MARK: Record<AnnotationKind, string> = { comment: "^", looks_good: "+", delete: "-" };

export interface SnapshotOptions {
  readonly cols?: number;
  readonly rows?: number;
  readonly scroll?: number;
  readonly notes?: readonly AnnotationAnchor[];
  readonly selection?: TextRange;
  readonly cache?: RenderCache;
}

export const snapshotDocument = (source: string, options: SnapshotOptions = {}): string => {
  const layout = new DocLayout(source, options.cols ?? 80, options.cache ?? new Map());
  const marks = (options.notes ?? []).map((anchor) => ({ mark: MARK[anchor.kind], range: resolveAnchor(anchor, source, (index) => layout.blockOf(index)) }));
  const ranges = [...marks, ...(options.selection === undefined ? [] : [{ mark: "~", range: options.selection }])];
  const from = options.scroll ?? 0;
  const out: string[] = [];
  layout.rows.slice(from, from + (options.rows ?? layout.rows.length)).forEach((row) => {
    out.push(row.cells.map((cell) => cell.ch).join("").replace(/\s+$/, ""));
    const under = row.cells.map((cell) => {
      const hit = ranges.find((entry) => entry.range !== null && cell.off !== null && cell.off >= entry.range.start && cell.off < entry.range.end);
      return hit === undefined ? " ".repeat(cell.w) : hit.mark.repeat(cell.w);
    }).join("").replace(/\s+$/, "");
    if (under !== "") out.push(under);
  });
  const orphans = marks.filter((entry) => entry.range === null).length;
  if (orphans > 0) out.push(`[${orphans} outdated]`);
  return out.join("\n");
};
