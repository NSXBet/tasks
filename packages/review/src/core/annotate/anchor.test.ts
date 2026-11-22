import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { byteOffsetOf, gitBlobSha, indexOfByteOffset, lineSpan, makeAnchor, parseAnchor, resolveAnchor, serializeAnchor } from "./anchor";
import { annotationFeedback } from "./feedback";

const anchorOn = (source: string, quote: string, block?: number) => {
  const start = source.indexOf(quote);
  return makeAnchor({ source, start, end: start + quote.length, kind: "comment", ...(block === undefined ? {} : { block }) });
};

describe("annotation anchor (plannotator-tui anchor.rs / resolve.rs)", () => {
  test("captures quote, 32-char context each side, byte range and git blob version", () => {
    const source = "Ship the **login page** by Friday.";
    const anchor = makeAnchor({ source, start: 11, end: 21, kind: "looks_good", block: 0, rendered: "login page" });
    expect(anchor.quote).toBe("login page");
    expect(anchor.prefix).toBe("Ship the **");
    expect(anchor.suffix).toBe("** by Friday.");
    expect(anchor.source).toEqual({ start: 11, end: 21, version: createHash("sha1").update(`blob ${Buffer.byteLength(source)}\0${source}`).digest("hex") });
    expect(anchor.kind).toBe("looks_good");
    const long = `${"a".repeat(50)}QUOTE${"b".repeat(50)}`;
    const ctx = anchorOn(long, "QUOTE");
    expect(ctx.prefix).toBe("a".repeat(32));
    expect(ctx.suffix).toBe("b".repeat(32));
  });

  test("byte offsets survive multi-byte text", () => {
    const source = "日本語のテキストです。選択範囲。後ろの文脈。";
    const start = source.indexOf("選択");
    const anchor = makeAnchor({ source, start, end: start + 4, kind: "comment" });
    expect(anchor.source!.start).toBe(byteOffsetOf(source, start));
    expect(anchor.source!.start).toBe(Buffer.byteLength(source.slice(0, start)));
    expect(indexOfByteOffset(source, anchor.source!.start)).toBe(start);
    expect(anchor.prefix).toBe("日本語のテキストです。");
    expect(resolveAnchor(anchor, source)).toEqual({ start, end: start + 4 });
  });

  test("unchanged document resolves to the stored range", () => {
    const source = "# A\n\nfirst\n\nsecond thing\n";
    expect(resolveAnchor(anchorOn(source, "second"), source)).toEqual({ start: 12, end: 18 });
  });

  test("survives text inserted above", () => {
    const source = "# A\n\nfirst\n\nsecond thing\n";
    const edited = "# A\n\ninserted paragraph\n\nfirst\n\nsecond thing\n";
    const at = edited.indexOf("second");
    expect(resolveAnchor(anchorOn(source, "second"), edited)).toEqual({ start: at, end: at + 6 });
  });

  test("orphans when the text is gone", () => {
    expect(resolveAnchor(anchorOn("one\n\ntwo\n", "two"), "one\n\nthree\n")).toBeNull();
  });

  test("duplicates disambiguate by context, then by the block hint", () => {
    const source = "alpha same\n\nbeta same\n";
    const second = source.lastIndexOf("same");
    const anchor = makeAnchor({ source, start: second, end: second + 4, kind: "comment" });
    const edited = `intro\n\n${source}`;
    expect(resolveAnchor(anchor, edited)).toEqual({ start: edited.lastIndexOf("same"), end: edited.lastIndexOf("same") + 4 });
    const bare = { ...anchor, prefix: "", suffix: "", block: 1, source: undefined };
    const blocks = (index: number): number => (index < 11 ? 0 : 1);
    expect(resolveAnchor(bare, source, blocks)).toEqual({ start: second, end: second + 4 });
  });

  test("round-trips through its stored form; foreign quote-only anchors parse", () => {
    const anchor = anchorOn("hello world", "world", 0);
    expect(parseAnchor(JSON.parse(JSON.stringify(serializeAnchor(anchor))))).toEqual(anchor);
    expect(parseAnchor({ quote: "Overview" })).toEqual({ kind: "comment", quote: "Overview", prefix: "", suffix: "" });
    expect(parseAnchor({ kind: "delete" })).toBeNull();
    expect(parseAnchor("nope")).toBeNull();
  });

  test("lineSpan is 1-based over the range's first and last byte", () => {
    const source = "a\nbb\nccc\n";
    expect(lineSpan(source, 2, 4)).toEqual({ line: 2, endLine: 2 });
    expect(lineSpan(source, 2, 8)).toEqual({ line: 2, endLine: 3 });
  });

  test("gitBlobSha matches git hash-object", () => {
    expect(gitBlobSha("")).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
    expect(gitBlobSha("hello\n")).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
  });
});

describe("numbered feedback (plannotator-tui export.rs)", () => {
  test("matches the agent-facing shape", () => {
    const source = "# Title\n\nShip the login page by Friday.\n\nDrop the `legacy` path.\n";
    const out = annotationFeedback("plan.md", [
      { kind: "comment", quote: "login page", body: "Which page?\nBe specific.", lines: lineSpan(source, source.indexOf("login"), source.indexOf("login") + 10) },
      { kind: "delete", quote: "Drop the `legacy` path.", body: "", lines: { line: 5, endLine: 5 } },
      { kind: "looks_good", quote: "Ship  the\nlogin", body: "Looks good.", lines: { line: 3, endLine: 4 } },
    ]);
    expect(out).toBe(
      "# Annotations on plan.md\n\n"
      + "## Annotation 1 (line 3)\nComment on: \"login page\"\n> Which page?\n> Be specific.\n\n"
      + "## Annotation 2 (line 5)\nRemove this:\n```\nDrop the `legacy` path.\n```\n> I don't want this.\n\n"
      + "## Annotation 3 (lines 3–4)\nLooks good: \"Ship the login\"\n\n",
    );
    expect(annotationFeedback("x", [])).toBe("No annotations.");
  });
});
