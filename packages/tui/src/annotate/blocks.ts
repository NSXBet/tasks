/**
 * Top-level markdown blocks with their exact source ranges — the unit the
 * annotator renders, caches, and focuses with `j` / `k` (plannotator-tui
 * `doc.rs`). A small line scanner, not a full CommonMark parser: headings
 * (ATX and setext), fenced code, block quotes, lists (with their nested and
 * continuation lines), tables, thematic breaks, and paragraphs. Anything else
 * is a paragraph, so every non-blank source line belongs to exactly one block.
 */

export type BlockKind = "heading" | "paragraph" | "code" | "list" | "quote" | "rule" | "table";

export interface Block {
  readonly index: number;
  readonly kind: BlockKind;
  /** String index of the first character (start of its first line). */
  readonly start: number;
  /** String index past the last character (end of its last line, before the newline). */
  readonly end: number;
  /** 1-based first and last source line. */
  readonly line: number;
  readonly endLine: number;
  /** Heading level (1–6). */
  readonly level?: number;
  /** A fenced code block's info string (first word). */
  readonly lang?: string;
}

interface Line {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const ATX = /^ {0,3}#{1,6}(\s|$)/;
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const LIST_ITEM = /^\s*([-*+]|\d{1,9}[.)])(\s+|$)/;
const QUOTE = /^ {0,3}>/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const SETEXT = /^ {0,3}(=+|-+)\s*$/;

const blank = (text: string): boolean => text.trim() === "";

const splitLines = (source: string): Line[] => {
  const lines: Line[] = [];
  let start = 0;
  for (;;) {
    const newline = source.indexOf("\n", start);
    const end = newline === -1 ? source.length : newline;
    const text = source.slice(start, end).replace(/\r$/, "");
    lines.push({ text, start, end: start + text.length });
    if (newline === -1) break;
    start = newline + 1;
  }
  if (lines.length > 1 && lines[lines.length - 1]!.text === "") lines.pop();
  return lines;
};

/** True when `text` starts a block that interrupts a paragraph. */
const interrupts = (text: string): boolean => FENCE.test(text) || ATX.test(text) || QUOTE.test(text) || RULE.test(text) || /^ {0,3}([-*+]|1[.)])\s+\S/.test(text);

/** The top-level blocks of `source`, in order. */
export const parseBlocks = (source: string): Block[] => {
  const lines = splitLines(source);
  const blocks: Block[] = [];
  const push = (kind: BlockKind, from: number, to: number, extra: { level?: number; lang?: string } = {}): void => {
    blocks.push({ index: blocks.length, kind, start: lines[from]!.start, end: lines[to]!.end, line: from + 1, endLine: to + 1, ...extra });
  };
  let at = 0;
  while (at < lines.length) {
    const text = lines[at]!.text;
    if (blank(text)) { at += 1; continue; }
    const fence = FENCE.exec(text);
    if (fence !== null) {
      const marker = fence[1]!;
      let end = at + 1;
      while (end < lines.length && !new RegExp(`^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`).test(lines[end]!.text)) end += 1;
      const last = Math.min(end, lines.length - 1);
      const lang = fence[2]!.trim().split(/[\s,{]/)[0] ?? "";
      push("code", at, last, lang === "" ? {} : { lang });
      at = last + 1;
      continue;
    }
    if (ATX.test(text)) {
      push("heading", at, at, { level: /^ {0,3}(#+)/.exec(text)![1]!.length });
      at += 1;
      continue;
    }
    if (RULE.test(text)) { push("rule", at, at); at += 1; continue; }
    if (QUOTE.test(text)) {
      let end = at;
      while (end + 1 < lines.length && !blank(lines[end + 1]!.text) && (QUOTE.test(lines[end + 1]!.text) || !interrupts(lines[end + 1]!.text))) end += 1;
      push("quote", at, end);
      at = end + 1;
      continue;
    }
    if (LIST_ITEM.test(text)) {
      let end = at;
      for (let next = at + 1; next < lines.length; next += 1) {
        const candidate = lines[next]!.text;
        if (!blank(candidate)) {
          // A non-indented line that is neither an item nor a lazy continuation ends the list.
          if (/^\S/.test(candidate) && !LIST_ITEM.test(candidate) && (blank(lines[next - 1]!.text) || interrupts(candidate))) break;
          end = next;
          continue;
        }
        // A blank line continues the list only when the next non-blank line is indented or another item.
        let ahead = next + 1;
        while (ahead < lines.length && blank(lines[ahead]!.text)) ahead += 1;
        if (ahead >= lines.length) break;
        const after = lines[ahead]!.text;
        if (!(/^\s+\S/.test(after) || LIST_ITEM.test(after))) break;
      }
      push("list", at, end);
      at = end + 1;
      continue;
    }
    if (text.includes("|") && at + 1 < lines.length && TABLE_SEPARATOR.test(lines[at + 1]!.text) && lines[at + 1]!.text.includes("-")) {
      let end = at + 1;
      while (end + 1 < lines.length && !blank(lines[end + 1]!.text) && lines[end + 1]!.text.includes("|")) end += 1;
      push("table", at, end);
      at = end + 1;
      continue;
    }
    let end = at;
    while (end + 1 < lines.length && !blank(lines[end + 1]!.text) && !interrupts(lines[end + 1]!.text)) {
      if (SETEXT.test(lines[end + 1]!.text)) break;
      end += 1;
    }
    const underline = end + 1 < lines.length ? SETEXT.exec(lines[end + 1]!.text) : null;
    if (underline !== null) {
      push("heading", at, end + 1, { level: underline[1]![0] === "=" ? 1 : 2 });
      at = end + 2;
      continue;
    }
    push("paragraph", at, end);
    at = end + 1;
  }
  return blocks;
};

/** The index of the block containing string index `index` (or the nearest one before it), or null. */
export const blockAt = (blocks: readonly Block[], index: number): number | null => {
  let found: number | null = null;
  for (const block of blocks) {
    if (block.start > index) break;
    found = block.index;
  }
  return found;
};
