/**
 * Annotation anchors: where a note on a document points, and how it is found
 * again after the document changed. Copied from plannotator-tui
 * (`crates/plannotator-tui-schema/src/anchor.rs`, `resolve.rs`), adapted:
 *
 * - `quote` is the selected **raw source** text (markup included). It is the
 *   truth the resolver searches for; context and the byte range only rank and
 *   shortcut.
 * - `prefix` / `suffix`: up to {@link CONTEXT_CHARS} characters of raw source
 *   on either side of the quote.
 * - `source`: the UTF-8 byte range into the raw markdown, pinned to the
 *   document version (`version`: git blob sha of the raw bytes) it was made
 *   against.
 * - `block`: index of the top-level block the range starts in; a hint, never
 *   authority.
 * - `rendered`: the selection as shown (markup hidden), for readers that
 *   search rendered text.
 *
 * Re-finding is quote-primary (W3C TextQuoteSelector style): the stored range
 * wins while it still holds the quote between its context; otherwise every
 * occurrence of the quote is ranked by matching context, then by distance to
 * the block hint. A quote that is nowhere in the document is an orphan —
 * shown as "outdated", kept, and still sent — never bound to the wrong text.
 *
 * Browser-safe and dependency-free: the web and the TUI share it. Offsets the
 * callers pass and get back are JS string indices; only the stored range is
 * in bytes.
 */

/** Characters of raw-source context captured on each side of the quote. */
export const CONTEXT_CHARS = 32;

/** What a note says about its text. A tag, never body text. */
export type AnnotationKind = "comment" | "looks_good" | "delete";
export const ANNOTATION_KINDS: readonly AnnotationKind[] = ["comment", "looks_good", "delete"];

export const isAnnotationKind = (value: unknown): value is AnnotationKind =>
  typeof value === "string" && (ANNOTATION_KINDS as readonly string[]).includes(value);

/** A byte range into the raw markdown, pinned to the document version it was made against. */
export interface AnnotationSourceRange {
  readonly start: number;
  readonly end: number;
  /** Git blob sha of the raw bytes ({@link gitBlobSha}). */
  readonly version: string;
}

/**
 * What a note on a diff points at, besides lines: a whole file (`file`) or the
 * whole change (`change`). Absent: a quote of a document or of diff lines.
 */
export type AnnotationScope = "file" | "change";

export interface AnnotationAnchor {
  readonly kind: AnnotationKind;
  /** A diff note on a whole file or the whole change; such a note has no quote. */
  readonly scope?: AnnotationScope;
  /** The selected raw-source text. */
  readonly quote: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly source?: AnnotationSourceRange;
  readonly block?: number;
  /** The selection as rendered (markup hidden). */
  readonly rendered?: string;
}

/** A resolved range, in JS string indices into the current source. */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

const encoder = new TextEncoder();

/** UTF-8 byte offset of string index `index` in `source`. */
export const byteOffsetOf = (source: string, index: number): number => encoder.encode(source.slice(0, Math.max(0, Math.min(index, source.length)))).length;

/** String index of UTF-8 byte offset `byte` (floored onto a character boundary). */
export const indexOfByteOffset = (source: string, byte: number): number => {
  let bytes = 0;
  for (let index = 0; index < source.length; index += 1) {
    if (bytes >= byte) return index;
    const code = source.codePointAt(index)!;
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes + size > byte) return index;
    bytes += size;
    if (code >= 0x10000) index += 1;
  }
  return source.length;
};

/** Clamp `start..end` into `source` and off the middle of a surrogate pair. */
const clamp = (source: string, start: number, end: number): TextRange => {
  const fix = (index: number): number => {
    const at = Math.max(0, Math.min(index, source.length));
    const code = source.charCodeAt(at);
    return at > 0 && at < source.length && code >= 0xdc00 && code <= 0xdfff ? at - 1 : at;
  };
  const from = fix(start);
  return { start: from, end: Math.max(from, fix(end)) };
};

/** Up to {@link CONTEXT_CHARS} code points of `source` on each side of `start..end`. */
const context = (source: string, start: number, end: number): { readonly prefix: string; readonly suffix: string } => {
  const before = Array.from(source.slice(0, start));
  const after = Array.from(source.slice(end));
  return { prefix: before.slice(Math.max(0, before.length - CONTEXT_CHARS)).join(""), suffix: after.slice(0, CONTEXT_CHARS).join("") };
};

/** Build the anchor for a selection `start..end` (string indices) of `source`. */
export const makeAnchor = (input: {
  readonly source: string;
  readonly start: number;
  readonly end: number;
  readonly kind: AnnotationKind;
  readonly block?: number;
  readonly rendered?: string;
}): AnnotationAnchor => {
  const { start, end } = clamp(input.source, input.start, input.end);
  const { prefix, suffix } = context(input.source, start, end);
  return {
    kind: input.kind,
    quote: input.source.slice(start, end),
    prefix,
    suffix,
    source: { start: byteOffsetOf(input.source, start), end: byteOffsetOf(input.source, end), version: gitBlobSha(input.source) },
    ...(input.block === undefined ? {} : { block: input.block }),
    ...(input.rendered === undefined || input.rendered === "" ? {} : { rendered: input.rendered }),
  };
};

/** True when the stored range still holds the stored quote between its stored context. */
const rangeIsCurrent = (source: string, range: TextRange, anchor: AnnotationAnchor): boolean =>
  range.start <= range.end
  && range.end <= source.length
  && source.slice(range.start, range.end) === anchor.quote
  && source.slice(0, range.start).endsWith(anchor.prefix)
  && source.slice(range.end).startsWith(anchor.suffix);

/** Among all occurrences of `needle`, prefer matching context, then proximity to the block hint. */
const bestOccurrence = (source: string, needle: string, anchor: AnnotationAnchor, blockOf: (index: number) => number | null): TextRange | null => {
  let best: { readonly score: number; readonly distance: number; readonly range: TextRange } | null = null;
  let from = 0;
  for (;;) {
    const start = source.indexOf(needle, from);
    if (start === -1) break;
    const end = start + needle.length;
    const score = (anchor.prefix !== "" && source.slice(0, start).endsWith(anchor.prefix) ? 1 : 0) + (anchor.suffix !== "" && source.slice(end).startsWith(anchor.suffix) ? 1 : 0);
    const block = blockOf(start);
    const distance = anchor.block !== undefined && block !== null ? Math.abs(anchor.block - block) : 0;
    if (best === null || score > best.score || (score === best.score && distance < best.distance)) best = { score, distance, range: { start, end } };
    from = start + Math.max(1, needle.length);
    if (from >= source.length) break;
  }
  return best?.range ?? null;
};

/**
 * Re-find `anchor` in `source` (which may have changed since). `blockOf` maps
 * a string index to its top-level block, so the block hint can break ties.
 * Null: the quote is gone (an orphan, shown as outdated).
 */
export const resolveAnchor = (anchor: AnnotationAnchor, source: string, blockOf: (index: number) => number | null = () => null): TextRange | null => {
  if (anchor.source !== undefined) {
    const range = { start: indexOfByteOffset(source, anchor.source.start), end: indexOfByteOffset(source, anchor.source.end) };
    if (anchor.quote !== "" && rangeIsCurrent(source, range, anchor)) return range;
  }
  const quote = anchor.quote !== "" ? anchor.quote : anchor.rendered ?? "";
  if (quote.trim() === "") return null;
  const found = bestOccurrence(source, quote, anchor, blockOf);
  if (found !== null) return found;
  const trimmed = quote.trim();
  return trimmed !== quote ? bestOccurrence(source, trimmed, anchor, blockOf) : null;
};

/** 1-based first and last line of `start..end` (string indices). */
export const lineSpan = (source: string, start: number, end: number): { readonly line: number; readonly endLine: number } => {
  const lineAt = (index: number): number => {
    let count = 1;
    for (let at = source.indexOf("\n"); at !== -1 && at < index; at = source.indexOf("\n", at + 1)) count += 1;
    return count;
  };
  return { line: lineAt(start), endLine: lineAt(Math.max(start, end - 1)) };
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const int = (value: unknown): number | undefined => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined);

/** A stored anchor, read defensively: null when it carries no quote to search for. */
export const parseAnchor = (value: unknown): AnnotationAnchor | null => {
  if (!isObject(value)) return null;
  const quote = typeof value["quote"] === "string" ? value["quote"] : "";
  const rendered = typeof value["rendered"] === "string" ? value["rendered"] : "";
  const scope = value["scope"] === "file" || value["scope"] === "change" ? value["scope"] : undefined;
  if (quote === "" && rendered === "" && scope === undefined) return null;
  const raw = value["source"];
  const source = isObject(raw) && int(raw["start"]) !== undefined && int(raw["end"]) !== undefined
    ? { start: int(raw["start"])!, end: Math.max(int(raw["start"])!, int(raw["end"])!), version: typeof raw["version"] === "string" ? raw["version"] : "" }
    : undefined;
  const block = int(value["block"]);
  return {
    kind: isAnnotationKind(value["kind"]) ? value["kind"] : "comment",
    ...(scope === undefined ? {} : { scope }),
    quote,
    prefix: typeof value["prefix"] === "string" ? value["prefix"] : "",
    suffix: typeof value["suffix"] === "string" ? value["suffix"] : "",
    ...(source === undefined ? {} : { source }),
    ...(block === undefined ? {} : { block }),
    ...(rendered === "" ? {} : { rendered }),
  };
};

/** The anchor in its storable (JSON) form. */
export const serializeAnchor = (anchor: AnnotationAnchor): Record<string, string | number | Record<string, string | number>> => ({
  kind: anchor.kind,
  ...(anchor.scope === undefined ? {} : { scope: anchor.scope }),
  quote: anchor.quote,
  prefix: anchor.prefix,
  suffix: anchor.suffix,
  ...(anchor.source === undefined ? {} : { source: { start: anchor.source.start, end: anchor.source.end, version: anchor.source.version } }),
  ...(anchor.block === undefined ? {} : { block: anchor.block }),
  ...(anchor.rendered === undefined ? {} : { rendered: anchor.rendered }),
});

/* SHA-1, for the git blob sha (`blob <len>\0<bytes>`), pure so the browser can run it. */

const rotl = (value: number, bits: number): number => (value << bits) | (value >>> (32 - bits));

const sha1 = (bytes: Uint8Array): string => {
  const length = bytes.length;
  const blocks = ((length + 8) >>> 6) + 1;
  const words = new Uint32Array(blocks * 16);
  for (let index = 0; index < length; index += 1) words[index >>> 2]! |= bytes[index]! << (24 - (index % 4) * 8);
  words[length >>> 2]! |= 0x80 << (24 - (length % 4) * 8);
  words[blocks * 16 - 1] = (length * 8) >>> 0;
  words[blocks * 16 - 2] = Math.floor((length * 8) / 0x100000000);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  for (let block = 0; block < blocks; block += 1) {
    for (let t = 0; t < 16; t += 1) w[t] = words[block * 16 + t]!;
    for (let t = 16; t < 80; t += 1) w[t] = rotl(w[t - 3]! ^ w[t - 8]! ^ w[t - 14]! ^ w[t - 16]!, 1);
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let t = 0; t < 80; t += 1) {
      const f = t < 20 ? (b & c) | (~b & d) : t < 40 ? b ^ c ^ d : t < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
      const k = t < 20 ? 0x5a827999 : t < 40 ? 0x6ed9eba1 : t < 60 ? 0x8f1bbcdc : 0xca62c1d6;
      const temp = (rotl(a, 5) + f + e + k + w[t]!) >>> 0;
      e = d; d = c; c = rotl(b, 30) >>> 0; b = a; a = temp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].map((value) => value.toString(16).padStart(8, "0")).join("");
};

/** Git blob sha of `text`'s UTF-8 bytes: the document version an anchor's byte range belongs to. */
export const gitBlobSha = (text: string): string => {
  const body = encoder.encode(text);
  const header = encoder.encode(`blob ${body.length}\u0000`);
  const all = new Uint8Array(header.length + body.length);
  all.set(header, 0);
  all.set(body, header.length);
  return sha1(all);
};
