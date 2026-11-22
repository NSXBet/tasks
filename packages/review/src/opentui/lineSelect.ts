/**
 * Line cursor and selection over a rendered diff: which rendered row carries
 * which line of which side, and how a pointer position maps back to a line.
 * Both the paint (`HunkDiffBody`) and the mouse use these, so a row is one
 * thing on screen and in the model.
 */
import type { DiffRow } from "../ui/diff/diffRows";

export type DiffSide = "old" | "new";

/** A line of one side of the diff (1-based, as the patch numbers it). */
export interface HunkDiffLineRef {
  readonly side: DiffSide;
  readonly line: number;
}

/** An inclusive run of lines on one side. */
export interface HunkDiffLineRange {
  readonly side: DiffSide;
  readonly from: number;
  readonly to: number;
}

/** A pointer event on the diff body, resolved to the line under it. */
export interface HunkDiffLineMouse extends HunkDiffLineRef {
  readonly phase: "down" | "drag" | "up";
}

/** The old and new line numbers a rendered row carries (undefined where the side has none). */
export const rowLineNumbers = (row: DiffRow): { readonly old?: number; readonly new?: number } => {
  if (row.type === "split-line") {
    return {
      ...(row.left.kind === "empty" || row.left.lineNumber === undefined ? {} : { old: row.left.lineNumber }),
      ...(row.right.kind === "empty" || row.right.lineNumber === undefined ? {} : { new: row.right.lineNumber }),
    };
  }
  if (row.type === "unified-line") {
    return {
      ...(row.cell.kind === "addition" || row.cell.oldLineNumber === undefined ? {} : { old: row.cell.oldLineNumber }),
      ...(row.cell.kind === "deletion" || row.cell.newLineNumber === undefined ? {} : { new: row.cell.newLineNumber }),
    };
  }
  return {};
};

export const rowCarries = (row: DiffRow, side: DiffSide, line: number): boolean => rowLineNumbers(row)[side] === line;

export const rowInRange = (row: DiffRow, range: HunkDiffLineRange): boolean => {
  const line = rowLineNumbers(row)[range.side];
  return line !== undefined && line >= range.from && line <= range.to;
};

/** The line a pointer at `column` of a rendered row means: a split row's left half is the old side. */
export const rowLineAt = (row: DiffRow, column: number, width: number): HunkDiffLineRef | null => {
  const lines = rowLineNumbers(row);
  if (row.type === "split-line") {
    const preferred: DiffSide = column < Math.floor(width / 2) ? "old" : "new";
    const side = lines[preferred] !== undefined ? preferred : preferred === "old" ? "new" : "old";
    return lines[side] === undefined ? null : { side, line: lines[side]! };
  }
  if (lines.new !== undefined) return { side: "new", line: lines.new };
  if (lines.old !== undefined) return { side: "old", line: lines.old };
  return null;
};
