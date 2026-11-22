/**
 * A selection in document coordinates and its conversion to a source range
 * (plannotator-tui `app/selection.rs`). Anchor and head are row/cell
 * positions in the row map; `wholeRows` (`V`) covers whole rows whichever
 * cells the ends are on.
 */
import type { DocLayout, Position, TextRange } from "./layout.js";

export interface Selection {
  readonly anchor: Position;
  readonly head: Position;
  readonly wholeRows: boolean;
  /** A mouse drag in progress. */
  readonly dragging: boolean;
}

export const startSelection = (at: Position, wholeRows = false, dragging = false): Selection => ({ anchor: at, head: at, wholeRows, dragging });

const before = (left: Position, right: Position): boolean => left.row < right.row || (left.row === right.row && left.col <= right.col);

/** Start and end in reading order. */
export const ordered = (selection: Selection): readonly [Position, Position] => {
  const [a, b] = before(selection.anchor, selection.head) ? [selection.anchor, selection.head] : [selection.head, selection.anchor];
  return selection.wholeRows ? [{ row: a.row, col: 0 }, b] : [a, b];
};

/** A character selection whose ends meet selects nothing yet (a click). */
export const isEmpty = (selection: Selection): boolean =>
  !selection.wholeRows && selection.anchor.row === selection.head.row && selection.anchor.col === selection.head.col;

/** Cells of `row` covered by the selection (`end` exclusive), if any. */
export const columnsOn = (selection: Selection, row: number, rowWidth: number): { readonly start: number; readonly end: number } | null => {
  const [a, b] = ordered(selection);
  if (row < a.row || row > b.row) return null;
  if (selection.wholeRows) return rowWidth > 0 ? { start: 0, end: rowWidth } : null;
  const start = row === a.row ? a.col : 0;
  const end = row === b.row ? b.col + 1 : rowWidth;
  return start < end ? { start, end } : null;
};

/** The source range the selection covers (null when it covers only decoration). */
export const selectionRange = (layout: DocLayout, selection: Selection): TextRange | null => {
  const [a, b] = ordered(selection);
  return layout.rangeOver(a.row, b.row, (row, width) => columnsOn(selection, row, width));
};
