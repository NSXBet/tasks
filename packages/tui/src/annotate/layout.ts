/**
 * The row map (plannotator-tui `layout.rs` + `wrap.rs`): every block's
 * cached render wrapped to the current width, one blank row between blocks
 * (two above a level-1/2 heading). Every screen cell knows its block and,
 * where it shows real text, its absolute source offset — so a selection made
 * in screen coordinates becomes a source range, and a source range (a note)
 * becomes highlighted cells, across wraps and resizes.
 *
 * Coordinates: `row` indexes {@link DocLayout.rows}; `col` is a cell index in
 * the row (a wide character is one cell of width 2). {@link screenColumn} and
 * {@link cellAtColumn} convert to and from terminal columns.
 */
import { blockAt, parseBlocks, type Block } from "./blocks.js";
import { cachedRender, type Cell, type RLine, type RenderCache } from "./render.js";

export interface Row {
  readonly cells: readonly Cell[];
  /** The block the row belongs to; -1 for the gap rows between blocks. */
  readonly block: number;
}

export interface Position {
  readonly row: number;
  readonly col: number;
}

export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** The code bar and the space after it. */
const BAR: readonly Cell[] = [{ ch: "▐", w: 1, off: null, tone: "label", attrs: 0 }, { ch: " ", w: 1, off: null, tone: "deco", attrs: 0 }];
const space = (tone: Cell["tone"] = "deco"): Cell => ({ ch: " ", w: 1, off: null, tone, attrs: 0 });

const rebase = (cells: readonly Cell[], base: number): Cell[] => cells.map((cell) => (cell.off === null ? cell : { ...cell, off: cell.off + base }));
const widthOf = (cells: readonly Cell[]): number => cells.reduce((sum, cell) => sum + cell.w, 0);

/** Word-wrap one logical line: break after spaces, continuation rows indented by `hang`. */
const wrapWords = (cells: readonly Cell[], width: number, hang: number): Cell[][] => {
  if (widthOf(cells) <= width) return [[...cells]];
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let used = 0;
  let breakAt = -1;
  const indent = Math.min(hang, Math.max(0, width - 8));
  const startRow = (): void => {
    row = Array.from({ length: rows.length === 0 ? 0 : indent }, () => space());
    used = row.length;
    breakAt = -1;
  };
  startRow();
  for (const cell of cells) {
    if (used + cell.w > width && used > (rows.length === 0 ? 0 : indent)) {
      if (cell.ch === " ") {
        // The break falls on a space: it ends this row and is dropped.
        rows.push(row);
        startRow();
        continue;
      }
      if (breakAt > 0) {
        const carry = row.slice(breakAt);
        rows.push(row.slice(0, breakAt - 1));
        startRow();
        for (const moved of carry) { row.push(moved); used += moved.w; }
      } else {
        rows.push(row);
        startRow();
      }
    }
    row.push(cell);
    used += cell.w;
    if (cell.ch === " ") breakAt = row.length;
  }
  rows.push(row);
  return rows;
};

/** Character-wrap a code line beside the bar; the label goes at the right of the first row when it fits. */
const wrapCode = (line: RLine, cells: readonly Cell[], width: number): Cell[][] => {
  const room = Math.max(1, width - BAR.length);
  const rows: Cell[][] = [];
  let row: Cell[] = [...BAR];
  let used = 0;
  for (const cell of cells) {
    if (used + cell.w > room) { rows.push(row); row = [...BAR]; used = 0; }
    row.push(cell);
    used += cell.w;
  }
  rows.push(row);
  if (line.label !== undefined) {
    const first = rows[0]!;
    const free = width - widthOf(first);
    if (free >= line.label.length + 1) {
      first.push(...Array.from({ length: free - line.label.length }, () => space()), ...Array.from(line.label).map((ch) => ({ ch, w: 1, off: null, tone: "label" as const, attrs: 0 })));
    }
  }
  return rows;
};

const clip = (cells: readonly Cell[], width: number): Cell[] => {
  const out: Cell[] = [];
  let used = 0;
  for (const cell of cells) {
    if (used + cell.w > width) break;
    out.push(cell);
    used += cell.w;
  }
  return out;
};

/** One block's rows at `width`. */
const wrapBlock = (lines: readonly RLine[], base: number, width: number): Cell[][] => {
  const rows: Cell[][] = [];
  for (const line of lines) {
    const cells = rebase(line.cells, base);
    if (line.mode === "rule") {
      const ch = line.ruleChar ?? "─";
      rows.push(Array.from({ length: Math.max(1, width) }, (_, index) => ({ ch, w: 1, off: index === 0 && line.ruleOff !== null && line.ruleOff !== undefined ? line.ruleOff + base : null, tone: line.ruleTone ?? "rule", attrs: 0 })));
    } else if (line.mode === "code") rows.push(...wrapCode(line, cells, width));
    else if (line.mode === "clip") rows.push(clip(cells, width));
    else rows.push(...wrapWords(cells, Math.max(1, width), line.hang));
  }
  return rows;
};

/** A logical line in absolute offsets (search runs over these: a match can cross a wrap, never a hard break). */
export interface LogicalLine {
  readonly block: number;
  readonly cells: readonly Cell[];
}

export class DocLayout {
  readonly blocks: readonly Block[];
  readonly rows: Row[] = [];
  readonly logical: LogicalLine[] = [];
  /** First and last row of each block. */
  readonly blockRows: { readonly first: number; readonly last: number }[] = [];
  /** Every mapped cell, sorted by offset: offset → position lookups. */
  readonly #index: { readonly off: number; readonly row: number; readonly col: number }[] = [];

  constructor(readonly source: string, readonly width: number, cache: RenderCache, blocks?: readonly Block[]) {
    this.blocks = blocks ?? parseBlocks(source);
    for (const block of this.blocks) {
      if (block.index > 0) {
        this.rows.push({ cells: [], block: -1 });
        if (block.kind === "heading" && (block.level ?? 1) <= 2) this.rows.push({ cells: [], block: -1 });
      }
      const lines = cachedRender(cache, source.slice(block.start, block.end), block);
      for (const line of lines) if (line.mode !== "rule") this.logical.push({ block: block.index, cells: rebase(line.cells, block.start) });
      const first = this.rows.length;
      for (const cells of wrapBlock(lines, block.start, width)) this.rows.push({ cells, block: block.index });
      if (this.rows.length === first) this.rows.push({ cells: [], block: block.index });
      this.blockRows.push({ first, last: this.rows.length - 1 });
    }
    this.rows.forEach((row, rowIndex) => row.cells.forEach((cell, col) => { if (cell.off !== null) this.#index.push({ off: cell.off, row: rowIndex, col }); }));
    this.#index.sort((left, right) => left.off - right.off || left.row - right.row || left.col - right.col);
  }

  /** The cell at a position, if any. */
  cell(at: Position): Cell | undefined {
    return this.rows[at.row]?.cells[at.col];
  }

  /** The block a string index belongs to (the anchor's block hint). */
  blockOf(index: number): number | null {
    return blockAt(this.blocks, index);
  }

  /** The block shown on a row (gap rows: the next block). */
  blockOfRow(row: number): number {
    for (let at = Math.max(0, Math.min(row, this.rows.length - 1)); at < this.rows.length; at += 1) {
      const block = this.rows[at]!.block;
      if (block !== -1) return block;
    }
    return Math.max(0, this.blocks.length - 1);
  }

  /** The position showing the first cell at or after source index `offset`. */
  locate(offset: number): Position | null {
    let low = 0;
    let high = this.#index.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.#index[mid]!.off < offset) low = mid + 1;
      else high = mid;
    }
    const hit = this.#index[low] ?? this.#index[this.#index.length - 1];
    return hit === undefined ? null : { row: hit.row, col: hit.col };
  }

  /**
   * The source range covered by the cells in `cols(row)` for rows `from..to`:
   * smallest mapped offset to just past the largest. Null when no selected
   * cell shows source text (only decoration).
   */
  rangeOver(from: number, to: number, cols: (row: number, width: number) => { readonly start: number; readonly end: number } | null): TextRange | null {
    let start = Number.POSITIVE_INFINITY;
    let end = Number.NEGATIVE_INFINITY;
    for (let row = Math.max(0, from); row <= Math.min(to, this.rows.length - 1); row += 1) {
      const cells = this.rows[row]!.cells;
      const span = cols(row, cells.length);
      if (span === null) continue;
      for (let col = span.start; col < Math.min(span.end, cells.length); col += 1) {
        const cell = cells[col]!;
        if (cell.off === null) continue;
        start = Math.min(start, cell.off);
        end = Math.max(end, cell.off + this.#charLength(cell.off));
      }
    }
    return Number.isFinite(start) ? { start, end } : null;
  }

  /** The text shown by `range`'s cells, rows joined without separators (what a reader saw). */
  renderedText(range: TextRange): string {
    let out = "";
    for (const line of this.logical) for (const cell of line.cells) if (cell.off !== null && cell.off >= range.start && cell.off < range.end) out += cell.ch;
    return out;
  }

  #charLength(offset: number): number {
    const code = this.source.codePointAt(offset);
    return code !== undefined && code > 0xffff ? 2 : 1;
  }

  /** Rows of plain text (decoration included), for snapshots. */
  plainRows(from = 0, count = this.rows.length): string[] {
    return this.rows.slice(from, from + count).map((row) => row.cells.map((cell) => cell.ch).join("").replace(/\s+$/, ""));
  }
}

/** Terminal column where cell `col` of `row` starts. */
export const screenColumn = (row: Row | undefined, col: number): number => (row === undefined ? 0 : widthOf(row.cells.slice(0, col)));

/** The cell under terminal column `column` (clamped to the row's last cell; 0 for an empty row). */
export const cellAtColumn = (row: Row | undefined, column: number): number => {
  if (row === undefined || row.cells.length === 0) return 0;
  let used = 0;
  for (let col = 0; col < row.cells.length; col += 1) {
    used += row.cells[col]!.w;
    if (column < used) return col;
  }
  return row.cells.length - 1;
};

/* Motions (plannotator-tui `keys.rs` cursor actions): h j k l w b e 0 $ over the row map. */

type CharClass = "word" | "space" | "punct";
const classOf = (ch: string | undefined): CharClass => (ch === undefined || /^\s+$/.test(ch) ? "space" : /^[\p{L}\p{N}_]/u.test(ch) ? "word" : "punct");

/** Positions in reading order; a row end reads as whitespace. */
const step = (layout: DocLayout, at: Position, dir: 1 | -1): Position | null => {
  const row = layout.rows[at.row];
  if (row === undefined) return null;
  const col = at.col + dir;
  if (col >= 0 && col < row.cells.length) return { row: at.row, col };
  for (let next = at.row + dir; next >= 0 && next < layout.rows.length; next += dir) {
    const cells = layout.rows[next]!.cells;
    if (cells.length > 0) return { row: next, col: dir === 1 ? 0 : cells.length - 1 };
  }
  return null;
};

const classAt = (layout: DocLayout, at: Position): CharClass => classOf(layout.cell(at)?.ch);
const rowBreak = (from: Position, to: Position): boolean => from.row !== to.row;

export type Motion = "left" | "right" | "up" | "down" | "word" | "back" | "end" | "line-start" | "line-end";

/** The nearest row with cells from `row` going `dir` (or `row` itself). */
const rowWithCells = (layout: DocLayout, row: number, dir: 1 | -1): number => {
  for (let at = row; at >= 0 && at < layout.rows.length; at += dir) if (layout.rows[at]!.cells.length > 0) return at;
  return Math.max(0, Math.min(row, layout.rows.length - 1));
};

/** Apply one motion; `goal` is the remembered terminal column for vertical moves. */
export const move = (layout: DocLayout, at: Position, motion: Motion, goal?: number): Position => {
  const rows = layout.rows;
  const row = rows[at.row];
  const clampCol = (rowIndex: number, col: number): Position => ({ row: rowIndex, col: Math.max(0, Math.min(col, Math.max(0, (rows[rowIndex]?.cells.length ?? 1) - 1))) });
  switch (motion) {
    case "left": return clampCol(at.row, at.col - 1);
    case "right": return clampCol(at.row, at.col + 1);
    case "line-start": return { row: at.row, col: 0 };
    case "line-end": return clampCol(at.row, (row?.cells.length ?? 1) - 1);
    case "up":
    case "down": {
      const dir = motion === "down" ? 1 : -1;
      const next = rowWithCells(layout, at.row + dir, dir);
      if (next === at.row || rows[next]!.cells.length === 0) return at;
      return { row: next, col: cellAtColumn(rows[next], goal ?? screenColumn(row, at.col)) };
    }
    case "word": {
      // To the start of the next word (a run of word or punctuation characters).
      let current = at;
      const start = classAt(layout, current);
      for (;;) {
        const next = step(layout, current, 1);
        if (next === null) return current;
        const cls = classAt(layout, next);
        if (cls !== "space" && (cls !== start || rowBreak(current, next))) return next;
        if (cls === "space") {
          let skip: Position | null = next;
          while (skip !== null && classAt(layout, skip) === "space") skip = step(layout, skip, 1);
          return skip ?? next;
        }
        current = next;
      }
    }
    case "back": {
      // To the start of this word, or of the previous one.
      let current = step(layout, at, -1);
      if (current === null) return at;
      while (current !== null && classAt(layout, current) === "space") {
        const prev: Position | null = step(layout, current, -1);
        if (prev === null) return current;
        current = prev;
      }
      const cls = classAt(layout, current);
      for (;;) {
        const prev = step(layout, current, -1);
        if (prev === null || rowBreak(prev, current) || classAt(layout, prev) !== cls) return current;
        current = prev;
      }
    }
    case "end": {
      // To the end of this word, or of the next one.
      let current = step(layout, at, 1);
      if (current === null) return at;
      while (current !== null && classAt(layout, current) === "space") {
        const next: Position | null = step(layout, current, 1);
        if (next === null) return current;
        current = next;
      }
      const cls = classAt(layout, current);
      for (;;) {
        const next = step(layout, current, 1);
        if (next === null || rowBreak(current, next) || classAt(layout, next) !== cls) return current;
        current = next;
      }
    }
  }
};

/* Search (plannotator-tui `doc_search.rs`): plain text over the text as shown, smart case. */

/** Every match of `query` in the rendered text, as source ranges in document order. */
export const searchLayout = (layout: DocLayout, query: string): TextRange[] => {
  if (query === "") return [];
  const fold = query === query.toLowerCase();
  const needle = fold ? query.toLowerCase() : query;
  const out: TextRange[] = [];
  for (const line of layout.logical) {
    const chars = line.cells.map((cell) => (fold ? cell.ch.toLowerCase() : cell.ch));
    const text = chars.join("");
    // Map string positions back to cells.
    const cellAt: number[] = [];
    chars.forEach((ch, index) => { for (let k = 0; k < ch.length; k += 1) cellAt.push(index); });
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + Math.max(1, needle.length))) {
      const cells = line.cells.slice(cellAt[at]!, cellAt[at + needle.length - 1]! + 1).filter((cell) => cell.off !== null);
      if (cells.length === 0) continue;
      out.push({ start: cells[0]!.off!, end: cells[cells.length - 1]!.off! + 1 });
    }
  }
  return out.sort((left, right) => left.start - right.start);
};
