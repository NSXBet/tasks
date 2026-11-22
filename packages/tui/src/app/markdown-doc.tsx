import { useMemo } from "react";
import { TextAttributes } from "@opentui/core";
import { DocLayout, type Row } from "../annotate/layout.js";
import { BOLD, ITALIC, STRIKE, UNDERLINE, type RenderCache, type Tone } from "../annotate/render.js";
import { colors } from "../theme.js";

/**
 * Markdown as rows of styled cells, through the annotator's renderer
 * (`annotate/layout.ts`: blocks → cells → wrapped rows). Used for the agent's
 * message in the Inbox thread and the task view's Messages tab.
 */

const toneColor = (tone: Tone): string => {
  switch (tone) {
    case "h1": case "h2": return colors.band;
    case "h3": case "tablehead": return colors.accent;
    case "code": case "codeblock": return colors.cyan;
    case "link": return colors.accent;
    case "quote": return colors.green;
    case "deco": case "label": case "rule": return colors.dim;
    default: return colors.text;
  }
};

const attributesOf = (attrs: number): number =>
  (attrs & BOLD ? TextAttributes.BOLD : 0) | (attrs & ITALIC ? TextAttributes.ITALIC : 0) | (attrs & UNDERLINE ? TextAttributes.UNDERLINE : 0) | (attrs & STRIKE ? TextAttributes.STRIKETHROUGH : 0);

const cache: RenderCache = new Map();

/** The wrapped rows of `source` at `width` columns. */
export const markdownRows = (source: string, width: number): readonly Row[] => new DocLayout(source, Math.max(10, width), cache).rows;

/** One row as runs of cells with the same colour and attributes. */
export const MarkdownRow = ({ row }: { readonly row: Row }) => {
  const runs: { text: string; fg: string; attributes: number }[] = [];
  for (const cell of row.cells) {
    const fg = toneColor(cell.tone);
    const attributes = attributesOf(cell.attrs);
    const last = runs[runs.length - 1];
    if (last !== undefined && last.fg === fg && last.attributes === attributes) last.text += cell.ch;
    else runs.push({ text: cell.ch, fg, attributes });
  }
  return (
    <text>
      {runs.length === 0 ? <span> </span> : runs.map((run, at) => <span key={at} fg={run.fg} attributes={run.attributes}>{run.text}</span>)}
    </text>
  );
};

/** A markdown text, rendered at `width`. */
export const MarkdownDoc = ({ source, width }: { readonly source: string; readonly width: number }) => {
  const rows = useMemo(() => markdownRows(source, width), [source, width]);
  return (
    <box style={{ flexDirection: "column" }}>
      {rows.map((row, index) => <box key={index} style={{ height: 1 }}><MarkdownRow row={row} /></box>)}
    </box>
  );
};
