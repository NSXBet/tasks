/**
 * The diff as lines: the model behind the diff review's line cursor and
 * selection (plannotator-tui `crates/plannotator-tui-review/src/patch.rs`,
 * `FilePatch`), read from the file's patch text. A line is one patch line with
 * the old and new line number it carries; the cursor is a line plus the side
 * (old / new) a note would anchor to. Pure.
 */
import { ANNOTATION_DEFAULT_BODY, CHANGE_PATH, diffAnchor, type AnnotationKind } from "@tasks/review/annotate";
import type { HunkDiffFile } from "@tasks/review/opentui";
import type { ReviewThread } from "@tasks/review";

export type Side = "old" | "new";

export interface DiffLine {
  readonly kind: "context" | "add" | "del";
  /** Old-side line number (context and deleted lines). */
  readonly old?: number;
  /** New-side line number (context and added lines). */
  readonly new?: number;
  /** The line's text without the `+` / `-` / space marker. */
  readonly text: string;
  /** Index of the `@@` hunk the line is in. */
  readonly hunk: number;
}

const parsed = new WeakMap<object, readonly DiffLine[]>();

/** Every context, added and deleted line of a file's patch, in patch order (cached per file value). */
export const diffLines = (file: HunkDiffFile): readonly DiffLine[] => {
  const known = parsed.get(file);
  if (known !== undefined) return known;
  const lines = parseLines(file);
  parsed.set(file, lines);
  return lines;
};

const parseLines = (file: HunkDiffFile): readonly DiffLine[] => {
  const lines: DiffLine[] = [];
  let hunk = -1;
  let oldNo = 0;
  let newNo = 0;
  for (const raw of (file.patch ?? "").split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header !== null) {
      hunk += 1;
      oldNo = Number(header[1]);
      newNo = Number(header[2]);
      continue;
    }
    if (hunk < 0 || raw.startsWith("\\")) continue;
    const marker = raw[0];
    if (marker === "+") { lines.push({ kind: "add", new: newNo, text: raw.slice(1), hunk }); newNo += 1; }
    else if (marker === "-") { lines.push({ kind: "del", old: oldNo, text: raw.slice(1), hunk }); oldNo += 1; }
    else if (marker === " ") { lines.push({ kind: "context", old: oldNo, new: newNo, text: raw.slice(1), hunk }); oldNo += 1; newNo += 1; }
  }
  return lines;
};

export const numberOn = (line: DiffLine, side: Side): number | undefined => (side === "old" ? line.old : line.new);

/** The cursor of the line mode: a line of the file (index into {@link diffLines}), the side it is on, and the selection anchor (`v`, a drag). */
export interface ReviewCursor {
  readonly side: Side;
  readonly index: number;
  readonly anchor: number | null;
}

const hasSide = (lines: readonly DiffLine[], index: number, side: Side): boolean => lines[index] !== undefined && numberOn(lines[index]!, side) !== undefined;

/** The cursor clamped into the lines, on a line that carries its side (else the other side). Null when there are no lines. */
export const settle = (lines: readonly DiffLine[], cursor: ReviewCursor): ReviewCursor | null => {
  if (lines.length === 0) return null;
  const index = Math.max(0, Math.min(lines.length - 1, cursor.index));
  const anchor = cursor.anchor === null ? null : Math.max(0, Math.min(lines.length - 1, cursor.anchor));
  if (hasSide(lines, index, cursor.side)) return { side: cursor.side, index, anchor };
  const other: Side = cursor.side === "old" ? "new" : "old";
  return { side: other, index, anchor };
};

/** The nearest line from `from` stepping by `step` (±1) that carries `side`; null at the end. */
const step = (lines: readonly DiffLine[], from: number, direction: 1 | -1, side: Side): number | null => {
  for (let index = from + direction; index >= 0 && index < lines.length; index += direction) if (hasSide(lines, index, side)) return index;
  return null;
};

/** `count` lines up / down on the cursor's side (the end if fewer remain). */
export const moveCursor = (lines: readonly DiffLine[], cursor: ReviewCursor, delta: number): ReviewCursor => {
  let index = cursor.index;
  const direction = delta < 0 ? -1 : 1;
  for (let left = Math.abs(delta); left > 0; left -= 1) {
    const next = step(lines, index, direction, cursor.side);
    if (next === null) break;
    index = next;
  }
  return { ...cursor, index };
};

/** Flip the side; on a line the other side lacks, move to the nearest line that has it. Ends the selection. */
export const switchSide = (lines: readonly DiffLine[], cursor: ReviewCursor): ReviewCursor => {
  const side: Side = cursor.side === "old" ? "new" : "old";
  if (hasSide(lines, cursor.index, side)) return { side, index: cursor.index, anchor: null };
  // The nearest such line; level, the paired one (an added line flips to the deletion it replaces and back).
  const after = step(lines, cursor.index, 1, side);
  const before = step(lines, cursor.index, -1, side);
  const index = before === null ? after : after === null ? before : cursor.index - before < after - cursor.index || (cursor.index - before === after - cursor.index && side === "old") ? before : after;
  return index === null ? cursor : { side, index, anchor: null };
};

/** First / last line of the cursor's side (`g` / `G`). */
export const edgeLine = (lines: readonly DiffLine[], cursor: ReviewCursor, last: boolean): ReviewCursor => {
  const indexes = lines.map((_, index) => index).filter((index) => hasSide(lines, index, cursor.side));
  const index = (last ? indexes[indexes.length - 1] : indexes[0]) ?? cursor.index;
  return { ...cursor, index };
};

/** The cursor on the first line of hunk `hunk` (its new side, else old). */
export const hunkStart = (lines: readonly DiffLine[], hunk: number, preferred: Side = "new"): ReviewCursor | null => {
  const index = lines.findIndex((line) => line.hunk === hunk && numberOn(line, preferred) !== undefined);
  if (index >= 0) return { side: preferred, index, anchor: null };
  const any = lines.findIndex((line) => line.hunk === hunk);
  return any < 0 ? null : settle(lines, { side: preferred, index: any, anchor: null });
};

/** The cursor with the whole of its hunk selected, on its side (`V`). */
export const selectHunk = (lines: readonly DiffLine[], cursor: ReviewCursor): ReviewCursor => {
  const hunk = lines[cursor.index]?.hunk;
  if (hunk === undefined) return cursor;
  const indexes = lines.map((line, index) => ({ line, index })).filter(({ line }) => line.hunk === hunk && numberOn(line, cursor.side) !== undefined).map(({ index }) => index);
  if (indexes.length === 0) return cursor;
  return { side: cursor.side, anchor: indexes[0]!, index: indexes[indexes.length - 1]! };
};

/** The index of the line carrying number `line` on `side` (the mouse and the rail jump to it). */
export const indexOfLine = (lines: readonly DiffLine[], side: Side, line: number): number => lines.findIndex((entry) => numberOn(entry, side) === line);

/** What the cursor selects: the lines of its side from anchor to cursor (or just the cursor's line). */
export interface LineSelection {
  readonly side: Side;
  /** Indexes into the lines, in order, only lines that carry the side. */
  readonly indexes: readonly number[];
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly before: readonly string[];
  readonly after: readonly string[];
}

export const selectionOf = (lines: readonly DiffLine[], cursor: ReviewCursor): LineSelection | null => {
  const low = Math.min(cursor.index, cursor.anchor ?? cursor.index);
  const high = Math.max(cursor.index, cursor.anchor ?? cursor.index);
  const indexes: number[] = [];
  for (let index = low; index <= high; index += 1) if (hasSide(lines, index, cursor.side)) indexes.push(index);
  if (indexes.length === 0) return null;
  const numbers = indexes.map((index) => numberOn(lines[index]!, cursor.side)!);
  const sameSide = (index: number): boolean => hasSide(lines, index, cursor.side);
  const before: string[] = [];
  for (let index = indexes[0]! - 1; index >= 0 && before.length < 2; index -= 1) if (sameSide(index)) before.unshift(lines[index]!.text);
  const after: string[] = [];
  for (let index = indexes[indexes.length - 1]! + 1; index < lines.length && after.length < 2; index += 1) if (sameSide(index)) after.push(lines[index]!.text);
  return {
    side: cursor.side,
    indexes,
    from: Math.min(...numbers),
    to: Math.max(...numbers),
    text: indexes.map((index) => lines[index]!.text).join("\n"),
    before,
    after,
  };
};

/** What `review.thread.create` needs for a note on diff lines, a file, or the whole change. */
export interface DiffNoteInput {
  readonly filePath: string;
  readonly line?: number;
  readonly endLine?: number;
  readonly side: Side;
  readonly body: string;
  readonly anchor: ReturnType<typeof diffAnchor>;
}


const bodyFor = (kind: AnnotationKind, body: string): string => (body.trim() !== "" ? body.trim() : kind === "comment" ? "" : ANNOTATION_DEFAULT_BODY[kind]);

export const lineNote = (path: string, selection: LineSelection, kind: AnnotationKind, body: string): DiffNoteInput => ({
  filePath: path,
  line: selection.from,
  ...(selection.to > selection.from ? { endLine: selection.to } : {}),
  side: selection.side,
  body: bodyFor(kind, body),
  anchor: diffAnchor({ kind, quote: selection.text, before: selection.before, after: selection.after }),
});

export const fileNote = (path: string, kind: AnnotationKind, body: string): DiffNoteInput => ({
  filePath: path,
  side: "new",
  body: bodyFor(kind, body),
  anchor: diffAnchor({ kind, scope: "file" }),
});

export const changeNote = (kind: AnnotationKind, body: string): DiffNoteInput => ({
  filePath: CHANGE_PATH,
  side: "new",
  body: bodyFor(kind, body),
  anchor: diffAnchor({ kind, scope: "change" }),
});

/** A thread made on the diff (lines, a file, or the whole change), as opposed to a quote of a document. */
export const isDiffNote = (thread: ReviewThread): boolean =>
  thread.anchor !== undefined && (thread.side !== undefined || thread.anchor.scope !== undefined);

/** Where a stored diff note stands against the current patch. */
export interface PlacedDiffNote {
  readonly thread: ReviewThread;
  readonly state: "here" | "moved" | "outdated" | "file" | "change";
  /** Current range on the thread's side; null for file / change notes and outdated ones. */
  readonly range: { readonly from: number; readonly to: number } | null;
}

/** Re-find one diff note: still at its lines, moved (its quote found elsewhere on the side), or outdated. */
export const placeDiffNote = (lines: readonly DiffLine[], thread: ReviewThread): PlacedDiffNote => {
  const anchor = thread.anchor;
  if (anchor?.scope === "change") return { thread, state: "change", range: null };
  if (anchor?.scope === "file" || thread.line === undefined) return { thread, state: "file", range: null };
  const side: Side = thread.side === "old" ? "old" : "new";
  const onSide = lines.filter((line) => numberOn(line, side) !== undefined);
  const quote = (anchor?.quote ?? "").split("\n");
  const from = thread.line;
  const to = thread.endLine ?? thread.line;
  const text = (first: number, count: number): string[] => onSide.slice(first, first + count).map((line) => line.text);
  const at = onSide.findIndex((line) => numberOn(line, side) === from);
  if (at >= 0 && text(at, quote.length).join("\n") === quote.join("\n") && numberOn(onSide[at + quote.length - 1] ?? onSide[at]!, side) === to) return { thread, state: "here", range: { from, to } };
  for (let start = 0; start + quote.length <= onSide.length; start += 1) {
    if (text(start, quote.length).join("\n") === quote.join("\n")) {
      return { thread, state: "moved", range: { from: numberOn(onSide[start]!, side)!, to: numberOn(onSide[start + quote.length - 1]!, side)! } };
    }
  }
  return { thread, state: "outdated", range: null };
};
