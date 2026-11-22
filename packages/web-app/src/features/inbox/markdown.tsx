/**
 * A small markdown renderer for agent messages: React elements only (no HTML string, nothing the agent
 * wrote is ever parsed as markup), styled by `.doc-html`. Blocks: headings, paragraphs, fenced code,
 * block quotes, bullet and numbered lists, rules. Inline: code, bold, italic, links (http, https, mailto
 * and in-app paths only; anything else stays text). Pictures show as a link to the picture.
 */
import { Fragment, type ReactNode } from "react";

const SAFE_URL = /^(?:https?:\/\/|mailto:|\/(?!\/)|#)/i;

const INLINE = /(`[^`]+`)|(!?\[[^\]]*\]\([^)\s]+\))|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)/;

/** Inline markdown to nodes. */
export const inline = (text: string, key = "i"): ReactNode[] => {
  const out: ReactNode[] = [];
  let rest = text;
  let n = 0;
  while (rest !== "") {
    const match = INLINE.exec(rest);
    if (match === null) { out.push(rest); break; }
    if (match.index > 0) out.push(rest.slice(0, match.index));
    const token = match[0];
    const k = `${key}-${n++}`;
    if (match[1] !== undefined) out.push(<code key={k}>{token.slice(1, -1)}</code>);
    else if (match[2] !== undefined) {
      const link = /^(!?)\[([^\]]*)\]\(([^)\s]+)\)$/.exec(token)!;
      const [, bang, label, url] = link;
      if (SAFE_URL.test(url!)) {
        out.push(<a key={k} href={url} target={url!.startsWith("/") || url!.startsWith("#") ? undefined : "_blank"} rel="noreferrer">{bang === "!" ? `🖼 ${label === "" ? url : label}` : inline(label!, k)}</a>);
      } else {
        out.push(bang === "!" ? `[picture: ${label === "" ? url : label}]` : label);
      }
    } else if (match[3] !== undefined) out.push(<strong key={k}>{inline(token.slice(2, -2), k)}</strong>);
    else out.push(<em key={k}>{inline(token.slice(1, -1), k)}</em>);
    rest = rest.slice(match.index + token.length);
  }
  return out;
};

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const FENCE = /^\s*(```|~~~)/;

/** Block markdown to nodes. */
export const Markdown = ({ text, className }: { readonly text: string; readonly className?: string }) => {
  const lines = text.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let i = 0;
  let n = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const key = `b${n++}`;
    if (line.trim() === "") { i += 1; continue; }
    const fence = FENCE.exec(line);
    if (fence !== null) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) { body.push(lines[i]!); i += 1; }
      i += 1;
      blocks.push(<pre key={key}><code>{body.join("\n")}</code></pre>);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading !== null) {
      const level = Math.min(heading[1]!.length + 2, 6);
      const Tag = `h${level}` as "h3";
      blocks.push(<Tag key={key}>{inline(heading[2]!, key)}</Tag>);
      i += 1;
      continue;
    }
    if (RULE.test(line)) { blocks.push(<hr key={key} />); i += 1; continue; }
    if (line.trimStart().startsWith(">")) {
      const quote: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith(">")) { quote.push(lines[i]!.trimStart().replace(/^>\s?/, "")); i += 1; }
      blocks.push(<blockquote key={key}><Markdown text={quote.join("\n")} /></blockquote>);
      continue;
    }
    if (BULLET.test(line) || NUMBERED.test(line)) {
      const ordered = NUMBERED.test(line) && !BULLET.test(line);
      const pattern = ordered ? NUMBERED : BULLET;
      const items: string[] = [];
      while (i < lines.length && (pattern.test(lines[i]!) || (items.length > 0 && /^\s{2,}\S/.test(lines[i]!)))) {
        const item = pattern.exec(lines[i]!);
        if (item !== null) items.push(item[1]!);
        else items[items.length - 1] += ` ${lines[i]!.trim()}`;
        i += 1;
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(<List key={key}>{items.map((item, index) => <li key={index}>{inline(item.replace(/^\[[ xX]\]\s+/, ""), `${key}-${index}`)}</li>)}</List>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() !== "" && !RULE.test(lines[i]!) && !FENCE.test(lines[i]!) && !HEADING.test(lines[i]!) && !BULLET.test(lines[i]!) && !NUMBERED.test(lines[i]!) && !lines[i]!.trimStart().startsWith(">")) {
      para.push(lines[i]!.trim());
      i += 1;
    }
    blocks.push(<p key={key}>{para.map((part, index) => <Fragment key={index}>{index > 0 ? <br /> : null}{inline(part, `${key}-${index}`)}</Fragment>)}</p>);
  }
  return <div className={className ?? "doc-html"}>{blocks}</div>;
};
