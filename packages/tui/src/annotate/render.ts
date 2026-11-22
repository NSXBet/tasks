/**
 * Per-block markdown rendering with a source map (plannotator-tui
 * `layout.rs` + `srcmap.rs`). Plannotator renders each block through a
 * markdown library and lines the plain output up with the source by a diff;
 * here the renderer is ours, so every rendered character records the source
 * offset it came from as it is produced — exact, no alignment step. Markup
 * the reader does not see (`#`, `**`, backticks, link targets, fences, `>`)
 * is dropped; decoration the reader sees but the source does not hold
 * (bullets, the quote bar, table borders, the code bar and label) carries no
 * offset, so it can be selected over but never quoted.
 *
 * Output is width-independent and cached per block by its text: offsets are
 * relative to the block's start, so a block that moved (text inserted above)
 * reuses its render. Wrapping to a width happens later (`layout.ts`).
 */
import type { Block } from "./blocks.js";

/** Text attributes, OR-ed. */
export const BOLD = 1;
export const ITALIC = 2;
export const UNDERLINE = 4;
export const STRIKE = 8;

export type Tone = "text" | "h1" | "h2" | "h3" | "code" | "link" | "quote" | "deco" | "codeblock" | "label" | "rule" | "tablehead";

/** One rendered character: what it shows, how wide, and where it came from. */
export interface Cell {
  readonly ch: string;
  /** Terminal columns (1 or 2). */
  readonly w: number;
  /** Source string index (relative to the block start in a render; absolute in a layout); null for decoration. */
  readonly off: number | null;
  readonly tone: Tone;
  readonly attrs: number;
}

/**
 * One logical rendered line. `wrap` lines word-wrap with `hang` columns of
 * continuation indent; `code` lines wrap by character beside a bar; `clip`
 * lines (tables) keep their columns and are cut at the width; `rule` lines
 * are drawn across the width.
 */
export interface RLine {
  readonly cells: readonly Cell[];
  readonly mode: "wrap" | "code" | "clip" | "rule";
  readonly hang: number;
  /** `rule`: the character drawn and the source offset of the first one. */
  readonly ruleChar?: string;
  readonly ruleOff?: number | null;
  readonly ruleTone?: Tone;
  /** `code`: the language label drawn at the right of the block's first row. */
  readonly label?: string;
}

/** A forced line break inside inline content. */
const BREAK: Cell = { ch: "\n", w: 0, off: null, tone: "text", attrs: 0 };

const widthOf = (ch: string): number => (ch === "\t" ? 1 : Math.max(0, Bun.stringWidth(ch)));

const PUNCT = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const WORDISH = /[\p{L}\p{N}_]/u;

/** Characters of `text[from, to)` as cells at their offsets, attributes as given. */
const plainCells = (text: string, from: number, to: number, tone: Tone, attrs: number, out: Cell[]): void => {
  for (let at = from; at < to;) {
    const code = text.codePointAt(at)!;
    const ch = String.fromCodePoint(code);
    pushChar(out, ch === "\t" ? " " : ch, at, tone, attrs);
    if (ch === "\t") out.push({ ch: " ", w: 1, off: null, tone, attrs });
    at += ch.length;
  }
};

const pushChar = (out: Cell[], ch: string, off: number | null, tone: Tone, attrs: number): void => {
  const w = widthOf(ch);
  const last = out[out.length - 1];
  // A zero-width character (combining mark, joiner) rides on the cell before it.
  if (w === 0 && last !== undefined && last !== BREAK) {
    out[out.length - 1] = { ...last, ch: last.ch + ch };
    return;
  }
  out.push({ ch, w: Math.max(1, w), off, tone, attrs });
};

/** Index of the closing delimiter `delim` for emphasis opened just before `from`, or -1. */
const closingDelimiter = (text: string, from: number, to: number, delim: string): number => {
  for (let at = text.indexOf(delim, from); at !== -1 && at + delim.length <= to; at = text.indexOf(delim, at + 1)) {
    if (at === from) continue;
    const before = text[at - 1]!;
    const after = text[at + delim.length];
    if (/\s/.test(before) || before === "\\") continue;
    // Not part of a longer run of the same character.
    if (after === delim[0] || text[at - 1] === delim[0]) continue;
    if (delim[0] === "_" && after !== undefined && WORDISH.test(after)) continue;
    return at;
  }
  return -1;
};

/** Index of the `]` closing a `[` at `open` (nesting counted), or -1. */
const closingBracket = (text: string, open: number, to: number): number => {
  let depth = 0;
  for (let at = open; at < to; at += 1) {
    const ch = text[at];
    if (ch === "\\") { at += 1; continue; }
    if (ch === "[") depth += 1;
    else if (ch === "]") { depth -= 1; if (depth === 0) return at; }
  }
  return -1;
};

/**
 * Inline markdown of `text[from, to)` as cells: emphasis, code spans, links,
 * images, autolinks, escapes; markup hidden. A soft line break becomes a
 * space mapped to the newline; a hard break (two trailing spaces or a
 * backslash) becomes {@link BREAK}. Leading indentation of continuation lines
 * is dropped.
 */
export const inlineCells = (text: string, from: number, to: number, tone: Tone, attrs: number, out: Cell[] = []): Cell[] => {
  let at = from;
  while (at < to) {
    const ch = text[at]!;
    if (ch === "\\" && at + 1 < to && PUNCT.test(text[at + 1]!)) {
      pushChar(out, text[at + 1]!, at + 1, tone, attrs);
      at += 2;
      continue;
    }
    if (ch === "\\" && text[at + 1] === "\n") { out.push(BREAK); at += 2; while (at < to && (text[at] === " " || text[at] === "\t")) at += 1; continue; }
    if (ch === "\n") {
      const hard = at >= from + 2 && text[at - 1] === " " && text[at - 2] === " ";
      if (hard) {
        while (out.length > 0 && out[out.length - 1]!.ch === " ") out.pop();
        out.push(BREAK);
      } else out.push({ ch: " ", w: 1, off: at, tone, attrs });
      at += 1;
      while (at < to && (text[at] === " " || text[at] === "\t")) at += 1;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (text[at + run] === "`") run += 1;
      const fence = "`".repeat(run);
      let close = text.indexOf(fence, at + run);
      while (close !== -1 && text[close + run] === "`") close = text.indexOf(fence, close + run + 1);
      if (close !== -1 && close + run <= to) {
        let inner = at + run;
        let innerEnd = close;
        if (text[inner] === " " && text[innerEnd - 1] === " " && innerEnd - inner > 2) { inner += 1; innerEnd -= 1; }
        for (let pos = inner; pos < innerEnd;) {
          const code = text.codePointAt(pos)!;
          const c = String.fromCodePoint(code);
          pushChar(out, c === "\n" ? " " : c, pos, "code", attrs);
          pos += c.length;
        }
        at = close + run;
        continue;
      }
      plainCells(text, at, at + run, tone, attrs, out);
      at += run;
      continue;
    }
    if (ch === "*" || ch === "_" || (ch === "~" && text[at + 1] === "~")) {
      let run = 1;
      while (text[at + run] === ch && run < 3) run += 1;
      if (ch === "~") run = 2;
      const next = text[at + run];
      const prev = at > 0 ? text[at - 1] : undefined;
      const opens = next !== undefined && !/\s/.test(next) && !(ch === "_" && prev !== undefined && WORDISH.test(prev));
      if (opens) {
        const delim = ch.repeat(run);
        const close = closingDelimiter(text, at + run, to, delim);
        if (close !== -1) {
          const flag = ch === "~" ? STRIKE : run === 1 ? ITALIC : run === 2 ? BOLD : BOLD | ITALIC;
          inlineCells(text, at + run, close, tone, attrs | flag, out);
          at = close + run;
          continue;
        }
      }
      plainCells(text, at, at + run, tone, attrs, out);
      at += run;
      continue;
    }
    if (ch === "[" || (ch === "!" && text[at + 1] === "[")) {
      const open = ch === "!" ? at + 1 : at;
      const close = closingBracket(text, open, to);
      if (close !== -1 && text[close + 1] === "(") {
        const end = text.indexOf(")", close + 2);
        if (end !== -1 && end < to && !text.slice(close + 2, end).includes("\n")) {
          if (ch === "!") out.push({ ch: "▣", w: 1, off: null, tone: "deco", attrs: 0 }, { ch: " ", w: 1, off: null, tone: "deco", attrs: 0 });
          inlineCells(text, open + 1, close, "link", attrs | UNDERLINE, out);
          at = end + 1;
          continue;
        }
      }
      pushChar(out, ch, at, tone, attrs);
      at += 1;
      continue;
    }
    if (ch === "<") {
      const end = text.indexOf(">", at + 1);
      if (end !== -1 && end < to && /^(https?:\/\/|mailto:)[^\s<>]+$/.test(text.slice(at + 1, end))) {
        plainCells(text, at + 1, end, "link", attrs | UNDERLINE, out);
        at = end + 1;
        continue;
      }
    }
    const code = text.codePointAt(at)!;
    const c = String.fromCodePoint(code);
    pushChar(out, c, at, tone, attrs);
    at += c.length;
  }
  return out;
};

/** Split inline cells at forced breaks into logical lines. */
const splitBreaks = (cells: readonly Cell[], make: (cells: Cell[], first: boolean) => RLine): RLine[] => {
  const lines: RLine[] = [];
  let current: Cell[] = [];
  for (const cell of cells) {
    if (cell === BREAK) { lines.push(make(current, lines.length === 0)); current = []; continue; }
    current.push(cell);
  }
  lines.push(make(current, lines.length === 0));
  return lines;
};

const deco = (text: string, tone: Tone = "deco"): Cell[] => Array.from(text).map((ch) => ({ ch, w: widthOf(ch), off: null, tone, attrs: 0 }));

interface SourceLine {
  readonly text: string;
  /** Offset of the line's first character, relative to the block start. */
  readonly start: number;
}

const linesOf = (text: string): SourceLine[] => {
  const lines: SourceLine[] = [];
  let start = 0;
  for (const line of text.split("\n")) {
    lines.push({ text: line.replace(/\r$/, ""), start });
    start += line.length + 1;
  }
  return lines;
};

const headingTone = (level: number): Tone => (level <= 1 ? "h1" : level === 2 ? "h2" : "h3");

const renderHeading = (text: string, block: Block): RLine[] => {
  const level = block.level ?? 1;
  const lines = linesOf(text);
  let cells: Cell[];
  if (/^ {0,3}#/.test(text)) {
    const first = lines[0]!;
    const marker = /^ {0,3}#{1,6}\s*/.exec(first.text)![0].length;
    let end = first.text.length;
    const closing = /\s+#+\s*$/.exec(first.text);
    if (closing !== null) end = closing.index;
    cells = inlineCells(text, first.start + marker, first.start + Math.max(marker, end), headingTone(level), BOLD);
  } else {
    // Setext: every line but the underline.
    const last = lines[lines.length - 2] ?? lines[0]!;
    cells = inlineCells(text, 0, last.start + last.text.length, headingTone(level), BOLD);
  }
  const out = splitBreaks(cells, (line) => ({ cells: line, mode: "wrap", hang: 0 }));
  if (level === 1) out.push({ cells: [], mode: "rule", hang: 0, ruleChar: "╍", ruleOff: null, ruleTone: "h1" });
  return out;
};

const renderParagraph = (text: string): RLine[] =>
  splitBreaks(inlineCells(text, 0, text.length, "text", 0), (line) => ({ cells: line, mode: "wrap", hang: 0 }));

const renderCode = (text: string, block: Block): RLine[] => {
  const lines = linesOf(text);
  const closing = lines.length > 1 && /^ {0,3}(`{3,}|~{3,})\s*$/.test(lines[lines.length - 1]!.text);
  const body = lines.slice(1, closing ? -1 : undefined);
  const label = block.lang !== undefined && !["text", "txt", "plain", "plaintext"].includes(block.lang.toLowerCase()) ? block.lang.replace(/^[{.]+|[}.]+$/g, "") : undefined;
  const out: RLine[] = body.map((line) => {
    const cells: Cell[] = [];
    plainCells(text, line.start, line.start + line.text.length, "codeblock", 0, cells);
    return { cells, mode: "code", hang: 0 };
  });
  if (out.length === 0) out.push({ cells: [], mode: "code", hang: 0 });
  return label === undefined || label === "" ? out : [{ ...out[0]!, label }, ...out.slice(1)];
};

const renderQuote = (text: string): RLine[] => {
  const out: RLine[] = [];
  let segment: Cell[] = [];
  const flush = (): void => {
    if (segment.length === 0) return;
    out.push(...splitBreaks(segment, (cells) => ({ cells: [...deco("▎ ", "quote"), ...cells], mode: "wrap", hang: 2 })));
    segment = [];
  };
  for (const line of linesOf(text)) {
    const marker = /^ {0,3}> ?/.exec(line.text);
    const from = line.start + (marker?.[0].length ?? 0);
    const to = line.start + line.text.length;
    if (text.slice(from, to).trim() === "") { flush(); continue; }
    if (segment.length > 0) segment.push({ ch: " ", w: 1, off: line.start - 1, tone: "quote", attrs: ITALIC });
    inlineCells(text, from, to, "quote", ITALIC, segment);
  }
  flush();
  return out.length === 0 ? [{ cells: deco("▎", "quote"), mode: "wrap", hang: 0 }] : out;
};

const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+|$)/;

const renderList = (text: string): RLine[] => {
  const out: RLine[] = [];
  const indents: number[] = [];
  let item: { prefix: Cell[]; cells: Cell[]; hang: number } | null = null;
  const flush = (): void => {
    if (item === null) return;
    const { prefix, hang } = item;
    // A blank line inside an item starts a new line; trailing ones (before the next item) draw nothing.
    while (item.cells.length > 0 && item.cells[item.cells.length - 1] === BREAK) item.cells.pop();
    out.push(...splitBreaks(item.cells, (cells, first) => ({ cells: first ? [...prefix, ...cells] : [...deco(" ".repeat(hang)), ...cells], mode: "wrap", hang })));
    item = null;
  };
  for (const line of linesOf(text)) {
    const match = LIST_ITEM.exec(line.text);
    if (match !== null) {
      flush();
      const indent = match[1]!.replace(/\t/g, "    ").length;
      while (indents.length > 0 && indents[indents.length - 1]! > indent) indents.pop();
      if (indents.length === 0 || indents[indents.length - 1]! < indent) indents.push(indent);
      const depth = indents.length - 1;
      const marker = match[2]!;
      const markerAt = line.start + match[1]!.length;
      let contentAt = line.start + match[0].length;
      const prefix: Cell[] = [...deco("  ".repeat(depth))];
      if (/\d/.test(marker)) {
        plainCells(text, markerAt, markerAt + marker.length, "deco", 0, prefix);
        prefix.push(...deco(" "));
      } else prefix.push(...deco(depth % 2 === 0 ? "• " : "◦ "));
      const task = /^\[([ xX])\]\s+/.exec(text.slice(contentAt, line.start + line.text.length));
      if (task !== null) {
        prefix.push({ ch: task[1] === " " ? "☐" : "☑", w: 1, off: contentAt, tone: "deco", attrs: 0 }, ...deco(" "));
        contentAt += task[0].length;
      }
      const hang = prefix.reduce((sum, cell) => sum + cell.w, 0);
      item = { prefix, cells: inlineCells(text, contentAt, line.start + line.text.length, "text", 0), hang };
      continue;
    }
    if (line.text.trim() === "") { if (item !== null && item.cells.length > 0 && item.cells[item.cells.length - 1] !== BREAK) item.cells.push(BREAK); continue; }
    const from = line.start + (/^\s*/.exec(line.text)?.[0].length ?? 0);
    if (item === null) {
      item = { prefix: [], cells: [], hang: 0 };
    } else if (item.cells.length > 0 && item.cells[item.cells.length - 1] !== BREAK) {
      item.cells.push({ ch: " ", w: 1, off: line.start - 1, tone: "text", attrs: 0 });
    }
    inlineCells(text, from, line.start + line.text.length, "text", 0, item.cells);
  }
  flush();
  return out;
};

/** Unescaped `|`-separated cells of one table row, as relative source ranges. */
const tableCells = (line: SourceLine): { readonly from: number; readonly to: number }[] => {
  const bars: number[] = [];
  for (let at = 0; at < line.text.length; at += 1) {
    if (line.text[at] === "\\") { at += 1; continue; }
    if (line.text[at] === "|") bars.push(at);
  }
  const edges = [-1, ...bars, line.text.length];
  const ranges: { from: number; to: number }[] = [];
  for (let index = 0; index + 1 < edges.length; index += 1) {
    let from = edges[index]! + 1;
    let to = edges[index + 1]!;
    while (from < to && /\s/.test(line.text[from]!)) from += 1;
    while (to > from && /\s/.test(line.text[to - 1]!)) to -= 1;
    ranges.push({ from: line.start + from, to: line.start + to });
  }
  // A leading or trailing pipe leaves an empty edge cell.
  if (line.text.trimStart().startsWith("|")) ranges.shift();
  if (line.text.trimEnd().endsWith("|") && !line.text.trimEnd().endsWith("\\|")) ranges.pop();
  return ranges;
};

const renderTable = (text: string): RLine[] => {
  const lines = linesOf(text);
  const rows = lines.filter((_, index) => index !== 1).map((line, index) => tableCells(line).map((range) => inlineCells(text, range.from, range.to, index === 0 ? "tablehead" : "text", index === 0 ? BOLD : 0)));
  const columns = Math.max(0, ...rows.map((row) => row.length));
  const widths = Array.from({ length: columns }, (_, column) => Math.max(1, ...rows.map((row) => (row[column] ?? []).reduce((sum, cell) => sum + cell.w, 0))));
  const out: RLine[] = rows.map((row) => {
    const cells: Cell[] = [];
    widths.forEach((width, column) => {
      if (column > 0) cells.push(...deco(" │ "));
      const content = row[column] ?? [];
      cells.push(...content, ...deco(" ".repeat(Math.max(0, width - content.reduce((sum, cell) => sum + cell.w, 0)))));
    });
    return { cells, mode: "clip", hang: 0 };
  });
  const rule = widths.map((width) => "─".repeat(width)).join("─┼─");
  return out.length === 0 ? out : [out[0]!, { cells: deco(rule), mode: "clip", hang: 0 }, ...out.slice(1)];
};

/** Render one block's text (offsets relative to the block start). */
export const renderBlock = (text: string, block: Block): RLine[] => {
  switch (block.kind) {
    case "heading": return renderHeading(text, block);
    case "code": return renderCode(text, block);
    case "quote": return renderQuote(text);
    case "list": return renderList(text);
    case "table": return renderTable(text);
    case "rule": return [{ cells: [], mode: "rule", hang: 0, ruleChar: "─", ruleOff: 0, ruleTone: "rule" }];
    default: return renderParagraph(text);
  }
};

/** Render cache shared across layouts (widths, reloads): keyed by block kind and text, offsets relative. */
export type RenderCache = Map<string, readonly RLine[]>;

export const cachedRender = (cache: RenderCache, text: string, block: Block): readonly RLine[] => {
  const key = `${block.kind}\u0000${block.level ?? ""}\u0000${block.lang ?? ""}\u0000${text}`;
  let lines = cache.get(key);
  if (lines === undefined) {
    lines = renderBlock(text, block);
    if (cache.size > 2000) cache.clear();
    cache.set(key, lines);
  }
  return lines;
};
