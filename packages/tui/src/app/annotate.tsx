import { join } from "node:path";
import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import { TextAttributes, type BoxRenderable, type MouseEvent, type TextareaRenderable } from "@opentui/core";
import type { ReviewThread } from "@tasks/review";
import { annotationFeedback, lineSpan, type AnnotationKind, type FeedbackEntry } from "@tasks/review/annotate";
import { navWidth, useApp, type AnnotateTarget } from "./context.js";
import type { RouteEntry } from "./routes.js";
import { colors } from "../theme.js";
import { truncate } from "../format.js";
import { readGuardedFile, type GuardedRead } from "../review/edit.js";
import { ReviewKeybar } from "./diff.js";
import { DocLayout, cellAtColumn, move, searchLayout, type Motion, type Position, type Row, type TextRange } from "../annotate/layout.js";
import { BOLD, ITALIC, STRIKE, UNDERLINE, type Cell, type RenderCache, type Tone } from "../annotate/render.js";
import { columnsOn, isEmpty, selectionRange, startSelection, type Selection } from "../annotate/selection.js";
import { terminalSource } from "../annotate/terminal.js";
import { claudeCodeHost, type Reply, type SessionChoice, type TranscriptHost } from "../annotate/transcript.js";
import { NO_TASK, PICK_SESSION, taskFinishedBy } from "../annotate/launch.js";
import { replyPath } from "@tasks/surface";
import { DESCRIPTION_PATH, noteInput, placeNotes, type AnnotateDocument, type PlacedNote } from "../annotate/notes.js";

/**
 * The annotator (`tk://annotate/<id>[?file=<path>]`, `a` on the task view,
 * `o` on a markdown artifact, `tk-tui annotate <file|task>`) — Plannotator
 * TUI's document annotating, copied:
 *
 * - The document is rendered block by block with a cell → source map
 *   (`annotate/layout.ts`), so a selection made on screen — `v` and motions,
 *   `V` whole rows, or a mouse drag — becomes a source range across wraps
 *   and resizes; `Enter` then offers `a` looks good · `c` comment · `d`
 *   delete · `y` copy (or press them straight away).
 * - Block focus: `j` / `k` move between blocks; `a` / `c` / `d` act on the
 *   whole block, `x` clears its notes.
 * - Notes are review threads on the task carrying a quote anchor (quote, 32
 *   characters of context each side, byte range, blob sha). Reloads re-find
 *   them by their quote; one whose quote is gone is shown "outdated" and kept.
 * - `E` sends new and edited notes, `R` resends all (review.send): the Claude
 *   Code wake delivers them to the agent's session as numbered feedback.
 * - Notes rail on the right (`z`), `Tab` to walk it (`e` edit, `x` remove),
 *   `/` search with `n` / `N`.
 *
 * The view owns all its keys; `esc` steps back (search, selection, cursor),
 * then returns to the task view.
 */

type Mode = "block" | "cursor" | "visual" | "toolbar" | "notes" | "search";

type Compose =
  | { readonly kind: "new"; readonly range: TextRange }
  | { readonly kind: "edit"; readonly note: PlacedNote };

interface Ui {
  readonly mode: Mode;
  readonly focus: number;
  readonly cursor: Position | null;
  /** Remembered terminal column for vertical cursor moves. */
  readonly goal: number | null;
  readonly selection: Selection | null;
  readonly scroll: number;
  readonly rail: "auto" | "open" | "closed";
  readonly note: number;
  readonly search: { readonly query: string; readonly matches: readonly TextRange[]; readonly at: number } | null;
  readonly searchDraft: string;
  readonly compose: Compose | null;
}

const INITIAL: Ui = { mode: "block", focus: 0, cursor: null, goal: null, selection: null, scroll: 0, rail: "auto", note: 0, search: null, searchDraft: "", compose: null };

/** Rows the page chrome takes: header, key bar (2), status bar, and slack. */
const CHROME_ROWS = 6;
const COMPOSE_ROWS = 6;
const GUTTER = 2;

const KIND_LABEL: Record<AnnotationKind, string> = { comment: "comment", looks_good: "looks good", delete: "delete" };
const KIND_GLYPH: Record<AnnotationKind, string> = { comment: "✎", looks_good: "✓", delete: "✗" };
const KIND_COLOR: Record<AnnotationKind, string> = { comment: colors.yellow, looks_good: colors.green, delete: colors.red };
const KIND_BG: Record<AnnotationKind, string> = { comment: "#3a3020", looks_good: "#22351f", delete: "#3d1f27" };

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

const inRange = (off: number | null, range: TextRange): boolean => off !== null && off >= range.start && off < range.end;

interface Paint {
  readonly selection: Selection | null;
  readonly cursor: Position | null;
  readonly notes: readonly PlacedNote[];
  readonly matches: readonly TextRange[];
  readonly current: TextRange | null;
}

/** One document row as styled spans: runs of cells with the same colours and attributes. */
const RowView = ({ row, index, paint, focused, width }: { readonly row: Row; readonly index: number; readonly paint: Paint; readonly focused: boolean; readonly width: number }) => {
  const selected = paint.selection === null ? null : columnsOn(paint.selection, index, row.cells.length);
  const runs: { text: string; fg: string; bg: string | undefined; attributes: number }[] = [];
  row.cells.forEach((cell: Cell, col) => {
    let bg: string | undefined;
    const note = paint.notes.find((entry) => entry.range !== null && inRange(cell.off, entry.range));
    if (note !== undefined) bg = KIND_BG[note.kind];
    if (paint.matches.some((match) => inRange(cell.off, match))) bg = "#4a3d1a";
    if (paint.current !== null && inRange(cell.off, paint.current)) bg = colors.orange;
    if (selected !== null && col >= selected.start && col < selected.end) bg = colors.selection;
    const isCursor = paint.cursor !== null && paint.cursor.row === index && paint.cursor.col === col;
    const fg = isCursor ? colors.bg : paint.current !== null && inRange(cell.off, paint.current) ? colors.bg : toneColor(cell.tone);
    if (isCursor) bg = colors.text;
    const attributes = attributesOf(cell.attrs);
    const last = runs[runs.length - 1];
    if (last !== undefined && last.fg === fg && last.bg === bg && last.attributes === attributes) last.text += cell.ch;
    else runs.push({ text: cell.ch, fg, bg, attributes });
  });
  if (paint.cursor !== null && paint.cursor.row === index && row.cells.length === 0) runs.push({ text: " ", fg: colors.bg, bg: colors.text, attributes: 0 });
  return (
    <box style={{ height: 1, flexDirection: "row", width }}>
      <text fg={colors.accent} content={focused ? "▌ " : "  "} />
      <text>
        {runs.length === 0 ? <span> </span> : runs.map((run, at) => <span key={at} fg={run.fg} bg={run.bg} attributes={run.attributes}>{run.text}</span>)}
      </text>
    </box>
  );
};

/** The notes rail: every note in reading order, its kind, line, quote and body; outdated and sent marked. */
const NotesRail = ({ notes, source, selected, focused, width, height }: {
  readonly notes: readonly PlacedNote[];
  readonly source: string;
  readonly selected: number;
  readonly focused: boolean;
  readonly width: number;
  readonly height: number;
}) => {
  const inner = Math.max(8, width - 3);
  const lineOf = (note: PlacedNote): string => {
    if (note.range === null) return "outdated";
    const line = source.slice(0, note.range.start).split("\n").length;
    return `L${line}`;
  };
  const rows: ReactNode[] = [];
  notes.forEach((note, index) => {
    const active = focused && index === selected;
    const status = note.range === null ? "⚠ outdated" : note.pending ? "● new" : "✓ sent";
    const statusColor = note.range === null ? colors.red : note.pending ? colors.yellow : colors.dim;
    // The kind's name goes when the rail is too narrow for the whole line.
    const tail = note.range === null ? ` · ${status}` : ` · ${lineOf(note)} · ${status}`;
    const kindText = ` ${KIND_GLYPH[note.kind]} ${index + 1}${2 + `${index + 1} ${KIND_LABEL[note.kind]}`.length + 2 + tail.length <= inner ? ` ${KIND_LABEL[note.kind]}` : ""}`;
    rows.push(
      <text key={`${note.thread.id}:h`}>
        <span fg={active ? colors.band : colors.dim}>{active ? "▸" : " "}</span>
        <span fg={KIND_COLOR[note.kind]}>{kindText}</span>
        <span fg={colors.dim}>{note.range === null ? " · " : ` · ${lineOf(note)} · `}</span>
        <span fg={statusColor}>{status}</span>
      </text>,
      <text key={`${note.thread.id}:q`} fg={colors.dim} content={truncate(`   “${note.quote.replace(/\s+/g, " ").trim()}”`, inner)} />,
    );
    if (!(note.kind !== "comment" && note.body.trim() === (note.kind === "looks_good" ? "Looks good." : "I don't want this."))) {
      const words = note.body.replace(/\s+/g, " ").trim();
      for (let at = 0, lines = 0; at < words.length && lines < 3; at += inner - 3, lines += 1) {
        rows.push(<text key={`${note.thread.id}:b${lines}`} fg={colors.text} content={`   ${words.slice(at, at + inner - 3)}`} />);
      }
    }
    rows.push(<text key={`${note.thread.id}:gap`} content=" " />);
  });
  return (
    <box style={{ width, flexShrink: 0, flexDirection: "column", paddingLeft: 1, overflow: "hidden" }} border={["left"]} borderStyle="single" borderColor={focused ? colors.borderFocus : colors.border}>
      <text fg={colors.dim} content={truncate(`NOTES · ${notes.length}${notes.length > 0 ? ` · ${notes.filter((note) => note.pending).length} new` : ""}`, inner)} />
      {notes.length === 0 ? <text fg={colors.dim} content={truncate("no notes — v select · c comment", inner)} /> : null}
      {rows.slice(0, Math.max(0, height - 1))}
    </box>
  );
};

/** The multi-line comment box: Enter saves, Shift/Alt+Enter or Ctrl+J add a line (Plannotator's compose keys). */
const ComposeBox = ({ title, initial, width, onSave }: { readonly title: string; readonly initial: string; readonly width: number; readonly onSave: (body: string) => void }) => {
  const ref = useRef<TextareaRenderable | null>(null);
  const full = ` ${title} · enter save · shift/alt+enter new line · esc cancel `;
  const short = ` ${title.split(" ")[0]} · enter save · esc cancel `;
  return (
    <box style={{ height: COMPOSE_ROWS, paddingLeft: 1, paddingRight: 1, flexShrink: 0 }} borderStyle="rounded" borderColor={colors.borderFocus} title={full.length <= width - 4 ? full : short}>
      <textarea
        ref={(node) => { ref.current = node; }}
        focused={true}
        initialValue={initial}
        height={COMPOSE_ROWS - 2}
        textColor={colors.text}
        backgroundColor={colors.bg}
        keyBindings={[
          { name: "return", action: "submit" },
          { name: "kpenter", action: "submit" },
          { name: "return", shift: true, action: "newline" },
          { name: "return", meta: true, action: "newline" },
          { name: "linefeed", action: "newline" },
          { name: "j", ctrl: true, action: "newline" },
        ]}
        onSubmit={() => onSave(ref.current?.plainText ?? "")}
      />
    </box>
  );
};

/** The annotator over one loaded document. */
/** The numbered feedback of these notes: what Send delivers and what the gate's result carries. */
const feedbackOf = (doc: AnnotateDocument, notes: readonly PlacedNote[]): string => {
  const entries: FeedbackEntry[] = notes.map((note) => ({
    kind: note.kind,
    quote: note.quote,
    body: note.body,
    lines: note.range === null ? null : lineSpan(doc.source, note.range.start, note.range.end),
  }));
  return notes.length === 0 ? "" : annotationFeedback(doc.path === DESCRIPTION_PATH ? `the description of ${doc.issueId}` : doc.path, entries).trimEnd();
};

export const Annotator = ({ doc, threads }: { readonly doc: AnnotateDocument; readonly threads: readonly ReviewThread[] }) => {
  const { state, actions } = useApp();
  const renderer = useRenderer();
  const { width: termWidth, height: termHeight } = useTerminalDimensions();
  const ui = useRef<Ui>(INITIAL);
  const [, bump] = useReducer((value: number) => value + 1, 0);
  const set = (patch: Partial<Ui>): void => { ui.current = { ...ui.current, ...patch }; bump(); };
  const cache = useRef<RenderCache>(new Map());
  const docBox = useRef<BoxRenderable | null>(null);

  const available = Math.max(40, termWidth - navWidth(state));
  const hasNotes = threads.some((thread) => thread.filePath === doc.path && thread.anchor !== undefined && (thread.status === "open" || thread.status === "sent"));
  const railShown = ui.current.rail === "open" || (ui.current.rail === "auto" && hasNotes) || ui.current.mode === "notes";
  const railWidth = railShown ? Math.max(28, Math.min(48, Math.floor(available * 0.32))) : 0;
  const docWidth = Math.max(20, available - railWidth - 1);
  const layout = useMemo(() => new DocLayout(doc.source, Math.max(10, docWidth - GUTTER - 1), cache.current), [doc.source, docWidth]);
  const notes = useMemo(() => placeNotes(threads, doc.path, layout), [threads, doc.path, layout]);
  const bodyRows = Math.max(4, termHeight - CHROME_ROWS - (ui.current.compose !== null ? COMPOSE_ROWS : 0) - (ui.current.mode === "search" ? 1 : 0));

  // Keep indices inside the document after a reload or resize.
  const u = ui.current;
  const focus = Math.max(0, Math.min(u.focus, layout.blocks.length - 1));
  const clampPos = (at: Position | null): Position | null => {
    if (at === null || layout.rows.length === 0) return null;
    const row = Math.max(0, Math.min(at.row, layout.rows.length - 1));
    return { row, col: Math.max(0, Math.min(at.col, Math.max(0, (layout.rows[row]?.cells.length ?? 1) - 1))) };
  };

  /** Scroll so rows `[from, to]` are visible. */
  const reveal = (scroll: number, from: number, to: number): number => {
    let next = scroll;
    if (to >= next + bodyRows) next = to - bodyRows + 1;
    if (from < next) next = from;
    return Math.max(0, Math.min(next, Math.max(0, layout.rows.length - bodyRows)));
  };

  const blockStart = (block: number): Position => {
    const span = layout.blockRows[block];
    if (span === undefined) return { row: 0, col: 0 };
    for (let row = span.first; row <= span.last; row += 1) {
      const col = layout.rows[row]!.cells.findIndex((cell) => cell.off !== null);
      if (col !== -1) return { row, col };
    }
    return { row: span.first, col: 0 };
  };

  const blockRange = (block: number): TextRange | null => {
    const found = layout.blocks[block];
    return found === undefined ? null : { start: found.start, end: found.end };
  };

  const copy = (text: string): void => {
    let ok = false;
    try { ok = renderer.copyToClipboardOSC52(text); } catch { ok = false; }
    actions.notify(ok ? `copied ${text.length} characters` : "clipboard unavailable");
  };

  const act = (kind: AnnotationKind | "copy", range: TextRange | null): void => {
    if (range === null || range.end <= range.start) { actions.notify("nothing to annotate there"); return; }
    if (kind === "copy") { copy(doc.source.slice(range.start, range.end)); set({ selection: null, mode: ui.current.cursor === null ? "block" : "cursor" }); return; }
    if (kind === "comment") { set({ compose: { kind: "new", range } }); actions.setInputCaptured(true); return; }
    void actions.createNote(doc.issueId, noteInput(doc, layout, range, kind, ""));
    set({ selection: null, mode: ui.current.cursor === null ? "block" : "cursor" });
  };

  const save = (body: string): void => {
    const compose = ui.current.compose;
    actions.setInputCaptured(false);
    set({ compose: null, selection: null, mode: ui.current.mode === "notes" ? "notes" : ui.current.cursor === null ? "block" : "cursor" });
    if (compose === null || body.trim() === "") return;
    if (compose.kind === "new") void actions.createNote(doc.issueId, noteInput(doc, layout, compose.range, "comment", body));
    else {
      const comment = compose.note.thread.comments[0];
      if (comment !== undefined) void actions.editNote(doc.issueId, compose.note.thread.id, comment.id, body.trim());
    }
  };

  const runSearch = (query: string, from: number): Ui["search"] => {
    const matches = searchLayout(layout, query);
    if (matches.length === 0) return query === "" ? null : { query, matches, at: -1 };
    const at = Math.max(0, matches.findIndex((match) => match.start >= from));
    return { query, matches, at };
  };

  /** Move the cursor (and view) onto the current search match. */
  const toMatch = (search: NonNullable<Ui["search"]>): Partial<Ui> => {
    const match = search.matches[search.at];
    if (match === undefined) return { search };
    const at = layout.locate(match.start);
    if (at === null) return { search };
    return { search, cursor: at, mode: ui.current.mode === "visual" ? "visual" : "cursor", focus: layout.blockOfRow(at.row), scroll: reveal(ui.current.scroll, at.row, at.row) };
  };

  const cursorOffset = (): number => {
    const at = clampPos(ui.current.cursor) ?? blockStart(focus);
    for (let row = at.row; row < layout.rows.length; row += 1) {
      const cells = layout.rows[row]!.cells;
      for (let col = row === at.row ? at.col : 0; col < cells.length; col += 1) if (cells[col]!.off !== null) return cells[col]!.off!;
    }
    return 0;
  };

  const notesInBlock = (block: number): PlacedNote[] => notes.filter((note) => note.range !== null && layout.blockOf(note.range.start) === block);

  useKeyboard((key) => {
    const current = ui.current;
    if (state.helpOpen || state.paletteOpen || state.modalId !== null) return;
    if (current.compose !== null) {
      if (key.name === "escape") { actions.setInputCaptured(false); set({ compose: null }); }
      return;
    }
    if (current.mode === "search") {
      if (key.name === "escape") { actions.setInputCaptured(false); set({ mode: current.cursor === null ? "block" : "cursor", search: null, searchDraft: "" }); }
      return; // the search input owns every other key
    }
    const seq = key.sequence;
    const name = key.name;
    const cursor = clampPos(current.cursor);
    const motion: Motion | null =
      name === "h" || name === "left" ? "left"
      : name === "l" || name === "right" ? "right"
      : name === "j" || name === "down" ? "down"
      : name === "k" || name === "up" ? "up"
      : seq === "w" ? "word" : seq === "b" ? "back" : seq === "e" ? "end"
      : seq === "0" || name === "home" ? "line-start" : seq === "$" || name === "end" ? "line-end"
      : null;

    // Keys every document mode shares.
    if (current.mode !== "notes" && current.mode !== "toolbar") {
      if (seq === "z") { set({ rail: railShown ? "closed" : "open" }); return; }
      if (seq === "/") { actions.setInputCaptured(true); set({ mode: "search", searchDraft: current.search?.query ?? "" }); return; }
      if ((seq === "n" || seq === "N") && current.search !== null && current.search.matches.length > 0) {
        const count = current.search.matches.length;
        const at = (current.search.at + (seq === "n" ? 1 : count - 1)) % count;
        set(toMatch({ ...current.search, at }));
        return;
      }
      if (state.gate?.gate === true && (seq === "A" || seq === "E")) {
        // The gate: A approves (unsent notes ride along), E sends and ends; either way the review ends here.
        const pending = notes.filter((note) => note.pending);
        const about = { context: doc.path === DESCRIPTION_PATH ? `Task: ${doc.issueId} (description)` : `File: ${doc.path}`, target: doc.absPath ?? `tk://annotate/${doc.issueId}` };
        void actions.gateFinish(doc.issueId, seq === "A" ? "approved" : "annotated", pending.map((note) => note.thread.id), feedbackOf(doc, pending), about);
        return;
      }
      if (seq === "E" || seq === "R") {
        const ids = (seq === "E" ? notes.filter((note) => note.pending) : notes).map((note) => note.thread.id);
        if (ids.length === 0) { actions.notify(seq === "E" ? "nothing new to send" : "no notes to send"); return; }
        void actions.sendNotes(doc.issueId, ids, seq === "R");
        return;
      }
      if (name === "tab" && notes.length > 0) { set({ mode: "notes", note: Math.min(current.note, notes.length - 1) }); return; }
    }

    switch (current.mode) {
      case "block": {
        if (seq === "q" && state.gate?.gate === true) {
          // Quitting a gated review dismisses it: nothing is sent.
          void actions.gateFinish(doc.issueId, "dismissed", [], "", { context: "", target: doc.absPath ?? `tk://annotate/${doc.issueId}` });
          return;
        }
        if (name === "escape" || seq === "q") {
          if (current.search !== null) { set({ search: null }); return; }
          actions.setView("task");
          return;
        }
        if (name === "j" || name === "down" || name === "k" || name === "up") {
          const next = Math.max(0, Math.min(layout.blocks.length - 1, focus + (name === "j" || name === "down" ? 1 : -1)));
          const span = layout.blockRows[next];
          set({ focus: next, scroll: span === undefined ? current.scroll : reveal(current.scroll, span.first, Math.min(span.last, span.first + bodyRows - 1)) });
          return;
        }
        if (seq === "g" || seq === "G") {
          const next = seq === "g" ? 0 : Math.max(0, layout.blocks.length - 1);
          const span = layout.blockRows[next];
          set({ focus: next, scroll: span === undefined ? 0 : reveal(current.scroll, span.first, span.last) });
          return;
        }
        if (key.ctrl && (name === "d" || name === "u")) {
          const target = Math.max(0, Math.min(layout.rows.length - 1, (layout.blockRows[focus]?.first ?? 0) + (name === "d" ? 1 : -1) * Math.floor(bodyRows / 2)));
          const next = layout.blockOfRow(target);
          set({ focus: next, scroll: Math.max(0, Math.min(current.scroll + (name === "d" ? 1 : -1) * Math.floor(bodyRows / 2), Math.max(0, layout.rows.length - bodyRows))) });
          return;
        }
        if (seq === "i" || name === "h" || name === "l" || name === "left" || name === "right") {
          set({ mode: "cursor", cursor: cursor !== null && layout.blockOfRow(cursor.row) === focus ? cursor : blockStart(focus), goal: null });
          return;
        }
        if (seq === "v" || seq === "V") {
          const at = cursor !== null && layout.blockOfRow(cursor.row) === focus ? cursor : blockStart(focus);
          set({ mode: "visual", cursor: at, selection: startSelection(at, seq === "V") });
          return;
        }
        if (seq === "a") { act("looks_good", blockRange(focus)); return; }
        if (seq === "c") { act("comment", blockRange(focus)); return; }
        if (seq === "d") { act("delete", blockRange(focus)); return; }
        if (seq === "y") { act("copy", blockRange(focus)); return; }
        if (seq === "x") {
          const ids = notesInBlock(focus).map((note) => note.thread.id);
          if (ids.length === 0) actions.notify("no notes on this block");
          else void actions.removeNotes(doc.issueId, ids);
          return;
        }
        return;
      }
      case "cursor":
      case "visual": {
        const at = cursor ?? blockStart(focus);
        if (name === "escape") {
          if (current.mode === "visual") { set({ mode: "cursor", selection: null }); return; }
          if (current.search !== null) { set({ search: null }); return; }
          set({ mode: "block", focus: layout.blockOfRow(at.row), cursor: null });
          return;
        }
        if (motion !== null) {
          const goal = motion === "up" || motion === "down" ? current.goal ?? undefined : undefined;
          const next = move(layout, at, motion, goal);
          const keepGoal = motion === "up" || motion === "down";
          const column = layout.rows[at.row] === undefined ? 0 : layout.rows[at.row]!.cells.slice(0, at.col).reduce((sum, cell) => sum + cell.w, 0);
          set({
            cursor: next,
            goal: keepGoal ? current.goal ?? column : null,
            focus: layout.blockOfRow(next.row),
            scroll: reveal(current.scroll, next.row, next.row),
            ...(current.mode === "visual" && current.selection !== null ? { selection: { ...current.selection, head: next } } : {}),
          });
          return;
        }
        if (current.mode === "cursor") {
          if (seq === "v" || seq === "V") { set({ mode: "visual", selection: startSelection(at, seq === "V") }); return; }
          const block = layout.blockOfRow(at.row);
          if (seq === "a") { act("looks_good", blockRange(block)); return; }
          if (seq === "c") { act("comment", blockRange(block)); return; }
          if (seq === "d") { act("delete", blockRange(block)); return; }
          if (seq === "x") {
            const ids = notesInBlock(block).map((note) => note.thread.id);
            if (ids.length > 0) void actions.removeNotes(doc.issueId, ids);
            return;
          }
          if (seq === "q") { actions.setView("task"); return; }
          return;
        }
        const range = current.selection === null ? null : selectionRange(layout, current.selection);
        if (name === "return" || name === "enter") { set({ mode: "toolbar" }); return; }
        if (seq === "a") { act("looks_good", range); return; }
        if (seq === "c") { act("comment", range); return; }
        if (seq === "d") { act("delete", range); return; }
        if (seq === "y") { act("copy", range); return; }
        return;
      }
      case "toolbar": {
        const range = current.selection === null ? null : selectionRange(layout, current.selection);
        if (name === "escape") { set({ mode: current.cursor === null ? "block" : "cursor", selection: null }); return; }
        if (seq === "a") act("looks_good", range);
        else if (seq === "c") act("comment", range);
        else if (seq === "d") act("delete", range);
        else if (seq === "y") act("copy", range);
        return;
      }
      case "notes": {
        if (name === "escape" || name === "tab") { set({ mode: current.cursor === null ? "block" : "cursor" }); return; }
        if (seq === "z") { set({ rail: "closed", mode: current.cursor === null ? "block" : "cursor" }); return; }
        if (name === "j" || name === "down" || name === "k" || name === "up") {
          set({ note: Math.max(0, Math.min(notes.length - 1, current.note + (name === "j" || name === "down" ? 1 : -1))) });
          return;
        }
        const note = notes[Math.min(current.note, notes.length - 1)];
        if (note === undefined) return;
        if (seq === "e") { actions.setInputCaptured(true); set({ compose: { kind: "edit", note } }); return; }
        if (seq === "x" || name === "delete") { void actions.removeNotes(doc.issueId, [note.thread.id]); set({ note: Math.max(0, current.note - (current.note >= notes.length - 1 ? 1 : 0)) }); return; }
        if (name === "return" || name === "enter") {
          if (note.range === null) { actions.notify("outdated: its text is no longer in the document"); return; }
          const at = layout.locate(note.range.start);
          if (at !== null) set({ mode: "block", focus: layout.blockOfRow(at.row), cursor: null, scroll: reveal(current.scroll, at.row, at.row) });
        }
        return;
      }
      default: return;
    }
  });

  // Mouse: drag selects (then the toolbar keys act), a click focuses the block under it, the wheel scrolls.
  const positionOf = (event: MouseEvent): Position | null => {
    const box = docBox.current;
    if (box === null) return null;
    const row = ui.current.scroll + (event.y - box.screenY);
    if (row < 0 || row >= layout.rows.length) return null;
    return { row, col: cellAtColumn(layout.rows[row], event.x - box.screenX - GUTTER) };
  };
  const onMouseDown = (event: MouseEvent): void => {
    if (ui.current.compose !== null || ui.current.mode === "search") return;
    const at = positionOf(event);
    if (at === null) return;
    set({ selection: startSelection(at, false, true), cursor: at, focus: layout.blockOfRow(at.row), mode: "visual" });
  };
  const onMouseDrag = (event: MouseEvent): void => {
    const selection = ui.current.selection;
    const at = positionOf(event);
    if (selection === null || !selection.dragging || at === null) return;
    set({ selection: { ...selection, head: at }, cursor: at, scroll: reveal(ui.current.scroll, at.row, at.row) });
  };
  const onMouseUp = (event: MouseEvent): void => {
    const selection = ui.current.selection;
    if (selection === null || !selection.dragging) return;
    const at = positionOf(event) ?? selection.head;
    const done = { ...selection, head: at, dragging: false };
    if (isEmpty(done)) set({ selection: null, mode: "block", cursor: null, focus: layout.blockOfRow(at.row) });
    else set({ selection: done, cursor: at, mode: "toolbar" });
  };
  const onMouseScroll = (event: MouseEvent): void => {
    const delta = event.scroll?.direction === "up" ? -3 : 3;
    set({ scroll: Math.max(0, Math.min(ui.current.scroll + delta, Math.max(0, layout.rows.length - bodyRows))) });
  };

  const scroll = Math.max(0, Math.min(u.scroll, Math.max(0, layout.rows.length - bodyRows)));
  const shownCursor = u.mode === "cursor" || u.mode === "visual" || u.mode === "toolbar" ? clampPos(u.cursor) : null;
  const paint: Paint = {
    selection: u.selection,
    cursor: u.mode === "cursor" || u.mode === "visual" ? shownCursor : null,
    notes,
    matches: u.search?.matches ?? [],
    current: u.search !== null && u.search.at >= 0 ? u.search.matches[u.search.at] ?? null : null,
  };
  const pendingCount = notes.filter((note) => note.pending).length;
  const outdated = notes.filter((note) => note.range === null).length;
  const range = u.selection === null ? null : selectionRange(layout, u.selection);
  const head = `${doc.issueId} / `;
  const right = `${notes.length} note${notes.length === 1 ? "" : "s"}${pendingCount > 0 ? ` · ${pendingCount} new` : ""}${outdated > 0 ? ` · ${outdated} outdated` : ""}  ${u.mode.toUpperCase()}`;
  const gated = state.gate?.gate === true;
  const approveLabel = `Approve${pendingCount > 0 ? ` with ${pendingCount} note${pendingCount === 1 ? "" : "s"}` : ""} (A)`;
  const keyLine = (() => {
    switch (u.mode) {
      case "cursor": return "hjkl w b e 0 $ move  v select  V rows  a/c/d block  / search  esc blocks";
      case "visual": return `hjkl w b e 0 $ extend  enter toolbar  a looks good  c comment  d delete  y copy  esc cancel${range === null ? "" : `  ${range.end - range.start} chars`}`;
      case "toolbar": return "a looks good  c comment  d delete  y copy  esc cancel";
      case "notes": return "j/k note  enter go to  e edit  x remove  tab/esc back";
      case "search": return "type to search  enter keep  esc close";
      default: return gated
        ? "j/k block  a looks good  c comment  d delete  x clear block  v select  V rows  i cursor  / search  n/N  z notes  tab notes  A approve  E send and finish  q dismiss"
        : "j/k block  a looks good  c comment  d delete  x clear block  v select  V rows  i cursor  / search  n/N  z notes  tab notes  E send new  R resend all  esc back";
    }
  })();

  return (
    <box style={{ flexDirection: "column", flexGrow: 1 }}>
      <box style={{ flexDirection: "row", height: 1, flexShrink: 0, paddingLeft: 1 }}>
        <text style={{ flexGrow: 1 }}>
          <span fg={colors.dim}>{head}</span>
          <span fg={colors.text} attributes={TextAttributes.BOLD}>{truncate(doc.name, Math.max(1, available - head.length - right.length - 4 - (gated ? approveLabel.length + 2 : 0)))}</span>
        </text>
        <text>
          <span fg={pendingCount > 0 ? colors.yellow : colors.dim}>{right}</span>
          {gated ? <span fg={colors.green} attributes={TextAttributes.BOLD}>{`  ${approveLabel}`}</span> : null}
          <span> </span>
        </text>
      </box>
      <box style={{ flexDirection: "row", flexGrow: 1 }}>
        <box
          ref={(node) => { docBox.current = node; }}
          style={{ flexDirection: "column", flexGrow: 1, overflow: "hidden" }}
          onMouseDown={onMouseDown}
          onMouseDrag={onMouseDrag}
          onMouseUp={onMouseUp}
          onMouseDragEnd={onMouseUp}
          onMouseScroll={onMouseScroll}
        >
          {layout.rows.length === 0 ? <text fg={colors.dim} content="  (empty document)" /> : null}
          {layout.rows.slice(scroll, scroll + bodyRows).map((row, offset) => (
            <RowView
              key={scroll + offset}
              row={row}
              index={scroll + offset}
              paint={paint}
              focused={u.mode === "block" && row.block === focus}
              width={docWidth}
            />
          ))}
        </box>
        {railShown ? <NotesRail notes={notes} source={doc.source} selected={u.note} focused={u.mode === "notes"} width={railWidth} height={bodyRows} /> : null}
      </box>
      {u.compose !== null ? (
        <ComposeBox
          key={u.compose.kind === "edit" ? u.compose.note.thread.id : `${u.compose.range.start}-${u.compose.range.end}`}
          title={u.compose.kind === "edit" ? "✎ edit note" : `✎ comment on “${truncate(doc.source.slice(u.compose.range.start, u.compose.range.end).replace(/\s+/g, " "), 24)}”`}
          initial={u.compose.kind === "edit" ? u.compose.note.body : ""}
          width={available}
          onSave={save}
        />
      ) : null}
      {u.mode === "search" ? (
        <box style={{ height: 1, flexDirection: "row", paddingLeft: 1, flexShrink: 0 }}>
          <text fg={colors.yellow} content="/" />
          <input
            focused={true}
            value={u.searchDraft}
            onInput={(value: string) => {
              const search = runSearch(value, cursorOffset());
              ui.current = { ...ui.current, searchDraft: value, ...(search === null ? { search: null } : toMatch(search)), mode: "search" };
              bump();
            }}
            onSubmit={() => { actions.setInputCaptured(false); set({ mode: ui.current.cursor === null ? "block" : "cursor" }); }}
          />
          <text fg={colors.dim} content={u.search === null ? "" : u.search.at < 0 ? " no match" : ` ${u.search.at + 1}/${u.search.matches.length}`} />
        </box>
      ) : null}
      <ReviewKeybar lines={[keyLine]} />
    </box>
  );
};

type Loaded = { readonly status: "loading" } | { readonly status: "read"; readonly outcome: GuardedRead };

const readMessage = (outcome: Exclude<GuardedRead, { ok: true }>, path: string): string =>
  outcome.reason === "escape" ? "refused: outside the worktree" : outcome.reason === "too-large" ? `file too large (${(outcome.size / (1024 * 1024)).toFixed(1)} MB)` : `not in the worktree: ${path}`;

/** Loads the target document (the task's description, or a file in its worktree) and its notes. */
const DocView = () => {
  const { state, actions } = useApp();
  const target: AnnotateTarget | null = state.annotate ?? (state.detailId === null ? null : { issueId: state.detailId, path: null });
  const issueId = target?.issueId ?? null;
  useEffect(() => {
    if (issueId !== null && state.review?.issueId !== issueId) actions.ensureReview(issueId);
  }, [issueId, state.review?.issueId, actions.ensureReview]);
  const review = state.review !== null && state.review.issueId === issueId ? state.review : null;
  const source = review?.source ?? null;
  const root = source === null ? null : source.worktree !== null ? source.cwd : state.store.surface.store.root;
  const path = target?.path ?? null;
  const [file, setFile] = useState<Loaded>({ status: "loading" });
  useEffect(() => {
    if (path === null || root === null || target?.terminal !== undefined) return;
    let alive = true;
    void readGuardedFile(root, path).then((outcome) => { if (alive) setFile({ status: "read", outcome }); });
    return () => { alive = false; };
  }, [path, root, source]);
  useKeyboard((key) => {
    if (doc !== null) return;
    if (key.name === "escape" || key.sequence === "q") actions.setView("task");
  });

  const issue = issueId === null ? undefined : state.board.issues.find((candidate) => candidate.id === issueId);
  const doc: AnnotateDocument | null = target === null
    ? null
    : target.terminal !== undefined && path !== null
      ? { issueId: target.issueId, path, name: target.terminal.name, source: terminalSource(target.terminal.text) }
    : path === null
      ? issue === undefined ? null : { issueId: target.issueId, path: DESCRIPTION_PATH, name: `${issue.title} — description`, source: issue.description }
      : file.status === "read" && file.outcome.ok ? { issueId: target.issueId, path, name: path, source: file.outcome.text, absPath: join(root ?? "", path) } : null;

  if (doc === null) {
    const message = target === null
      ? "nothing to annotate — open a task (t) and press a, or o on a markdown artifact"
      : path === null ? (state.stale ? "loading…" : `unknown issue ${target.issueId}`)
      : root === null ? (review?.loading ?? true ? "resolving review source…" : "no review source")
      : file.status === "loading" ? "reading…" : readMessage(file.outcome as Exclude<GuardedRead, { ok: true }>, path);
    return (
      <box style={{ flexDirection: "column", flexGrow: 1, paddingLeft: 1, paddingTop: 1 }}>
        <text fg={colors.dim} content={message} />
        <text fg={colors.dim} content="esc back to task" />
      </box>
    );
  }
  return <Annotator key={`${doc.issueId}:${doc.path}`} doc={doc} threads={review?.threads ?? []} />;
};

const PICKER_SESSIONS = 25;

const ago = (ms: number): string => {
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  return minutes < 60 ? `${minutes}m` : minutes < 2880 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`;
};

/**
 * The agent's last reply (`tk-tui annotate --last`, `tk://annotate/<id|_>?last=<session|->`):
 * read from the host's transcript (Claude Code), opened as a markdown document
 * whose notes are review threads at `tk:reply:<session>:<message uuid>` on the
 * task the session most recently finished (or the one named). Sent notes are
 * delivered to THAT session. Without a session, the project's 25 newest.
 */
const ReplyView = ({ host }: { readonly host: TranscriptHost }) => {
  const { state, actions } = useApp();
  const target = state.annotate!;
  const [picked, setPicked] = useState<string | null>(target.reply?.session ?? null);
  const [reply, setReply] = useState<Reply | null | "loading">("loading");
  const [choices, setChoices] = useState<readonly SessionChoice[] | null>(null);
  const [cursor, setCursor] = useState(0);
  const [warn, setWarn] = useState<string | null>(null);
  const { width: termWidth } = useTerminalDimensions();
  const root = state.store.surface.store.root;
  const dirs = useMemo(() => {
    const worktrees = state.board.issues.flatMap((issue) => (typeof issue.metadata["worktree"] === "string" && issue.metadata["worktree"] !== "" ? [issue.metadata["worktree"]] : []));
    return [root, ...worktrees];
  }, [root, state.board.issues]);
  const task = target.issueId !== "" ? target.issueId : picked === null ? null : taskFinishedBy(state.board.issues, picked);

  useEffect(() => {
    if (picked !== null) return;
    let alive = true;
    void host.recent(dirs, PICKER_SESSIONS).then((found) => { if (alive) setChoices(found); });
    return () => { alive = false; };
  }, [picked, host, dirs]);
  useEffect(() => {
    if (picked === null) return;
    let alive = true;
    setReply("loading");
    void host.lastReply(picked, dirs).then((found) => { if (alive) setReply(found); });
    return () => { alive = false; };
  }, [picked, host, dirs]);
  useEffect(() => {
    if (task !== null && state.review?.issueId !== task) actions.ensureReview(task);
  }, [task, state.review?.issueId, actions.ensureReview]);
  useKeyboard((key) => {
    if (reply !== "loading" && reply !== null && task !== null && picked !== null) return;
    if (key.name === "escape" || key.sequence === "q") { actions.setView("task"); return; }
    if (picked !== null || choices === null) return;
    if (key.sequence === "j" || key.name === "down") setCursor((at) => Math.min(choices.length - 1, at + 1));
    else if (key.sequence === "k" || key.name === "up") setCursor((at) => Math.max(0, at - 1));
    else if (key.name === "return") {
      const choice = choices[cursor];
      if (choice === undefined) return;
      if (target.issueId === "" && taskFinishedBy(state.board.issues, choice.session) === null) { setWarn(`${choice.session.slice(0, 8)} has not finished a task — open with --task <id>`); return; }
      setPicked(choice.session);
    }
  });

  const note = (message: string, extra?: string) => (
    <box style={{ flexDirection: "column", flexGrow: 1, paddingLeft: 1, paddingTop: 1 }}>
      <text fg={colors.dim} content={message} />
      {extra === undefined ? null : <text fg={colors.dim} content={extra} />}
      <text fg={colors.dim} content="esc back" />
    </box>
  );
  if (picked === null) {
    if (choices === null) return note("looking for sessions…");
    if (choices.length === 0) return note(`no ${host.name} sessions with a reply for this project`);
    return (
      <box style={{ flexDirection: "column", flexGrow: 1, paddingLeft: 1, paddingTop: 1 }}>
        <text fg={colors.accent} attributes={TextAttributes.BOLD} content={`annotate the last reply of … (${host.name}, ${choices.length} newest)`} />
        {choices.map((choice, at) => {
          const owner = target.issueId !== "" ? target.issueId : taskFinishedBy(state.board.issues, choice.session) ?? "no task";
          return <text key={choice.session} fg={at === cursor ? colors.text : colors.dim} content={truncate(`${at === cursor ? "▌ " : "  "}${choice.session.slice(0, 8)}  ${ago(choice.modifiedMs).padStart(4)}  ${owner.padEnd(12)} ${choice.preview}`, Math.max(20, termWidth - navWidth(state) - 3))} />;
        })}
        <text fg={colors.yellow} content={warn ?? " "} />
        <text fg={colors.dim} content="j/k choose · enter open · esc back" />
      </box>
    );
  }
  if (reply === "loading") return note("reading the transcript…");
  if (reply === null) return note(`no reply found for session ${picked} (${host.name}); looked in this project and its task worktrees`);
  if (task === null) return note(`session ${picked} has not finished a task`, `tk-tui annotate --last --session ${picked} --task <id> names the task its notes land on`);
  const review = state.review !== null && state.review.issueId === task ? state.review : null;
  const doc: AnnotateDocument = { issueId: task, path: replyPath(reply.session, reply.uuid), name: `the agent's last reply (${picked.slice(0, 8)})`, source: reply.text };
  return <Annotator key={`${doc.issueId}:${doc.path}`} doc={doc} threads={review?.threads ?? []} />;
};

/** The annotator: a task description or worktree file, or an agent's last reply. */
export const AnnotateView = () => {
  const { state } = useApp();
  const host = useMemo(() => claudeCodeHost(), []);
  return state.annotate?.reply !== undefined ? <ReplyView host={host} /> : <DocView />;
};

/** Deep link `tk://annotate/<id>` (the description) or `tk://annotate/<id>?file=<path>` (a worktree file). */
export const annotateRoute: RouteEntry = {
  kind: "annotate",
  path: ["annotate", ":id"],
  apply: (sink, params) => {
    const last = params["last"];
    if (last !== undefined) sink.openAnnotate({ issueId: params["id"] === NO_TASK ? "" : params["id"]!, path: null, reply: { session: last === PICK_SESSION || last === "" ? null : last } });
    else sink.openAnnotate({ issueId: params["id"]!, path: params["file"] ?? null });
  },
};
