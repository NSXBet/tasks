import { useEffect, useRef, useState, type ReactNode } from "react";
import { useKeyboard } from "@opentui/react";
import type { Row } from "../annotate/layout.js";
import { useApp } from "./context.js";
import { MarkdownRow, markdownRows } from "./markdown-doc.js";
import {
  EMPTY_DRAFT, acceptRecommended, ageOf, answerPayload, draftStatus, pickChoice, recommendedLabels, recommendedText, replyLines, splitBody, stopsOf, toggleSkip, typeOther, wrapText,
  type AnswerParams, type Message, type Question, type QuestionDraft, type Stop,
} from "../messages.js";
import { colors } from "../theme.js";

/**
 * A task's conversation as the TUI draws it (the web's `TaskThread`): every
 * agent message in order, its markdown body (the annotator's renderer) with a
 * question card in place of each `:::question` block, the replies already
 * sent, and one reply note with one Send. Used by the Inbox (a message row's
 * Enter) and the task view's Messages tab.
 *
 * Keys: j/k move between choices (and the Other row of each card) · J/K
 * between cards · space or ↵ toggles the choice (↵ on Other types) · o Other
 * (free text; a text question's answer) · s skip · r accept recommended · n the
 * card's note · m the reply note · S or ctrl+↵ send (one `message.answer` per
 * open message) · esc back. Typing lines take ↵ to keep, esc to drop.
 *
 * Picks are drafts held in memory per task until the Send (switching rows
 * keeps them). The Send folds each card's note into the one note as
 * `Q2 note: …` (see `answerPayload`).
 */

export interface ThreadApi {
  readonly load: () => Promise<readonly Message[]>;
  readonly answer: (params: AnswerParams) => Promise<void>;
}

interface Drafts { cards: Record<string, Record<string, QuestionDraft>>; note: string }
const draftStore = new Map<string, Drafts>();
const draftsOf = (key: string): Drafts => {
  let value = draftStore.get(key);
  if (value === undefined) { value = { cards: {}, note: "" }; draftStore.set(key, value); }
  return value;
};

type Span = readonly [text: string, fg?: string];
interface Line {
  readonly spans?: readonly Span[];
  readonly row?: Row;
  /** Index of the cursor stop this line is. */
  readonly stop?: number;
  /** The first line of a card: what the view scrolls to when the cursor enters it. */
  readonly anchor?: number;
  readonly bold?: boolean;
}

interface Edit { readonly kind: "other" | "note" | "reply"; readonly thread: string; readonly key: string; readonly value: string }

const KEYS = "j/k choice · J/K card · space pick · o other · s skip · r recommended · n note · m reply · S send · esc back";

export const ThreadPane = ({ task, draftKey, api, reloadKey, width, height, onSent, onBack }: {
  readonly task: string;
  readonly draftKey: string;
  readonly api: ThreadApi;
  /** Changes when the thread may have changed underneath (a live event). */
  readonly reloadKey: number | string;
  readonly width: number;
  readonly height: number;
  readonly onSent?: () => void;
  readonly onBack?: () => void;
}) => {
  const { actions } = useApp();
  const [messages, setMessages] = useState<readonly Message[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, bump] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [scroll, setScroll] = useState(0);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const store = draftsOf(draftKey);

  useEffect(() => {
    let alive = true;
    api.load().then(
      (loaded) => { if (alive) { setMessages(loaded); setError(null); } },
      (cause: unknown) => { if (alive) setError(cause instanceof Error ? cause.message : String(cause)); },
    );
    return () => { alive = false; };
  }, [api, reloadKey]);

  const list = messages ?? [];
  const stops = stopsOf(list);
  const at = Math.max(0, Math.min(cursor, stops.length - 1));
  const here: Stop | undefined = stops[at];
  const open = list.filter((message) => message.state === "open");
  const newestOpen = open.at(-1);
  const payloads = open.flatMap((message) => {
    const payload = answerPayload(task, message, store.cards[message.thread] ?? {}, message === newestOpen ? store.note : "");
    return payload === null ? [] : [payload];
  });

  const draftOf = (thread: string, key: string): QuestionDraft => store.cards[thread]?.[key] ?? EMPTY_DRAFT;
  const setDraft = (thread: string, key: string, next: QuestionDraft): void => {
    store.cards[thread] = { ...(store.cards[thread] ?? {}), [key]: next };
    setStatus(null);
    bump((n) => n + 1);
  };
  const questionOf = (stop: Stop | undefined): { readonly message: Message; readonly question: Question } | null => {
    if (stop === undefined) return null;
    const message = list.find((entry) => entry.thread === stop.thread);
    const question = message?.questions.find((entry) => entry.key === stop.key);
    return message === undefined || question === undefined ? null : { message, question };
  };

  const send = async (): Promise<void> => {
    if (busy || payloads.length === 0) return;
    setBusy(true);
    try {
      for (const payload of payloads) await api.answer(payload);
      for (const message of open) delete store.cards[message.thread];
      store.note = "";
      setStatus(`sent to the agent · ${payloads.length} repl${payloads.length === 1 ? "y" : "ies"}`);
      onSent?.();
      setMessages(await api.load());
    } catch (cause) {
      setStatus(`send failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    } finally { setBusy(false); }
  };

  const startEdit = (kind: Edit["kind"], stop: Stop | undefined): void => {
    if (kind === "reply") { if (newestOpen === undefined) return; setEdit({ kind, thread: newestOpen.thread, key: "", value: store.note }); }
    else {
      if (stop === undefined) return;
      const draft = draftOf(stop.thread, stop.key);
      setEdit({ kind, thread: stop.thread, key: stop.key, value: kind === "note" ? draft.note : draft.other });
    }
    actions.setInputCaptured(true);
  };
  const stopEdit = (): void => { setEdit(null); actions.setInputCaptured(false); };
  const commitEdit = (value: string): void => {
    if (edit === null) return;
    if (edit.kind === "reply") store.note = value;
    else {
      const found = questionOf({ kind: "other", thread: edit.thread, key: edit.key });
      if (found !== null) {
        const draft = draftOf(edit.thread, edit.key);
        setDraft(edit.thread, edit.key, edit.kind === "note" ? { ...draft, note: value } : typeOther(found.question, draft, value));
      }
    }
    stopEdit();
    bump((n) => n + 1);
  };

  const live = useRef({ edit, stops, at, here, list, payloads, busy });
  live.current = { edit, stops, at, here, list, payloads, busy };

  useKeyboard((key) => {
    const now = live.current;
    if (now.edit !== null) {
      if (key.name === "escape") stopEdit();
      return;
    }
    if (key.name === "escape") { onBack?.(); return; }
    if ((key.ctrl && (key.name === "return" || key.name === "enter")) || key.sequence === "S") { void send(); return; }
    const move = (to: number): void => setCursor(Math.max(0, Math.min(now.stops.length - 1, to)));
    const card = (step: number): void => {
      const cards = now.stops.map((stop, index) => (index === 0 || stop.key !== now.stops[index - 1]!.key || stop.thread !== now.stops[index - 1]!.thread ? index : -1)).filter((index) => index >= 0);
      const current = cards.filter((index) => index <= now.at).length - 1;
      const target = cards[Math.max(0, Math.min(cards.length - 1, current + step))];
      if (target !== undefined) setCursor(target);
    };
    if (key.sequence === "j" || key.name === "down") { if (now.stops.length === 0) setScroll((s) => s + 1); else move(now.at + 1); return; }
    if (key.sequence === "k" || key.name === "up") { if (now.stops.length === 0) setScroll((s) => Math.max(0, s - 1)); else move(now.at - 1); return; }
    if (key.sequence === "J") { card(1); return; }
    if (key.sequence === "K") { card(-1); return; }
    if (key.sequence === "m") { startEdit("reply", now.here); return; }
    const found = questionOf(now.here);
    if (found === null || now.here === undefined) return;
    const { question } = found;
    const draft = draftOf(now.here.thread, now.here.key);
    const stop = now.here;
    if (key.sequence === " " || key.name === "space" || key.name === "return" || key.name === "enter" || key.sequence === "x") {
      if (stop.kind === "choice") setDraft(stop.thread, stop.key, pickChoice(question, draft, stop.label, !draft.picks.includes(stop.label)));
      else if (stop.kind === "suggest") {
        const picked = recommendedText(question) === draft.other && draft.picks.length === 0;
        setDraft(stop.thread, stop.key, picked ? { ...draft, other: "" } : acceptRecommended(question, draft));
      } else startEdit("other", stop);
      return;
    }
    if (key.sequence === "o") startEdit("other", stop);
    else if (key.sequence === "n") startEdit("note", stop);
    else if (key.sequence === "s") setDraft(stop.thread, stop.key, toggleSkip(draft));
    else if (key.sequence === "r") setDraft(stop.thread, stop.key, acceptRecommended(question, draft));
  });

  /* ---------------- lines ---------------- */
  const inner = Math.max(20, width - 4);
  const lines: Line[] = [];
  const text = (spans: readonly Span[], extra: Partial<Line> = {}): void => { lines.push({ spans, ...extra }); };
  const blank = (): void => text([[" "]]);
  const stopIndex = (kind: Stop["kind"], thread: string, key: string, label?: string): number =>
    stops.findIndex((stop) => stop.kind === kind && stop.thread === thread && stop.key === key && (label === undefined || (stop.kind === "choice" && stop.label === label)));
  const bar = (rest: readonly Span[], extra: Partial<Line> = {}): void => text([["│ ", colors.border], ...rest], extra);

  const cardLines = (message: Message, question: Question, number: number): void => {
    const isOpen = message.state === "open" && message.unanswered.includes(question.key);
    const sent: Record<string, readonly string[] | string> = {};
    for (const reply of message.replies) Object.assign(sent, reply.answers ?? {});
    const draft = isOpen ? draftOf(message.thread, question.key) : EMPTY_DRAFT;
    const sentAnswer = sent[question.key];
    const picks = isOpen ? draft.picks : Array.isArray(sentAnswer) ? (sentAnswer as readonly string[]) : [];
    const other = isOpen ? draft.other : typeof sentAnswer === "string" ? sentAnswer : "";
    const status = isOpen ? draftStatus(draft) : sentAnswer === undefined ? "open" : "answered";
    const tag: Span = status === "answered" ? [isOpen ? "Answered" : "Sent", colors.green] : status === "skipped" ? ["Skipped", colors.dim] : ["Open", colors.dim];
    const eyebrow = message.questions.length > 1 ? `Question ${number} of ${message.questions.length}` : "Question";
    const tags: Span[] = [];
    if (question.stopped !== undefined) tags.push(["Stopped ", colors.red]);
    if (question.holdsUp !== undefined) tags.push(["Holds up ", colors.yellow]);
    const first = at >= 0 && isOpen ? stopIndex(question.kind === "text" ? "other" : "choice", message.thread, question.key, question.kind === "text" ? undefined : question.choices?.[0]?.label) : -1;
    text([["┌ ", colors.border], [eyebrow, colors.dim], [" · ", colors.border], tag, ...(tags.length > 0 ? [[" · ", colors.border] as Span, ...tags] : [])], first >= 0 ? { anchor: first } : {});
    for (const part of wrapText(question.prompt, inner)) bar([[part, colors.text]], { bold: true });
    if (question.stopped !== undefined) for (const [i, part] of wrapText(question.stopped, inner - 9).entries()) bar([[i === 0 ? "Stopped: " : "         ", colors.red], [part, colors.text]]);
    if (question.holdsUp !== undefined) for (const [i, part] of wrapText(question.holdsUp, inner - 10).entries()) bar([[i === 0 ? "Holds up: " : "          ", colors.yellow], [part, colors.text]]);
    if (question.context !== undefined) for (const part of wrapText(question.context, inner)) bar([[part, colors.dim]]);
    const recommended = recommendedLabels(question);
    const suggestion = recommendedText(question);
    const mark = (on: boolean): string => (question.kind === "multi" ? (on ? "[x]" : "[ ]") : on ? "(●)" : "( )");
    const gutter = (index: number): Span => (index >= 0 && index === at ? ["▸", colors.band] : [" "]);
    if (question.kind === "text") {
      if (question.recommended !== undefined && status !== "answered") bar([["Recommended: ", colors.green], [question.recommended, colors.text]]);
      const idx = isOpen ? stopIndex("other", message.thread, question.key) : -1;
      text([["│", colors.border], gutter(idx), [other === "" ? (isOpen ? "answer: (o to type)" : "(no answer)") : `answer: ${other}`, other === "" ? colors.dim : colors.text]], idx >= 0 ? { stop: idx } : {});
    } else {
      for (const choice of question.choices ?? []) {
        const idx = isOpen ? stopIndex("choice", message.thread, question.key, choice.label) : -1;
        const on = picks.includes(choice.label);
        const spans: Span[] = [["│", colors.border], gutter(idx), [`${mark(on)} `, on ? colors.band : colors.dim], [choice.label, colors.text]];
        if (choice.description !== undefined) spans.push([` — ${choice.description}`, colors.dim]);
        if (recommended.includes(choice.label)) spans.push(["  Recommended", colors.green]);
        if (choice.settled === true) spans.push(["  Settled", colors.green]);
        text(spans, idx >= 0 ? { stop: idx } : {});
      }
      if (suggestion !== null) {
        const idx = isOpen ? stopIndex("suggest", message.thread, question.key) : -1;
        const on = other === suggestion && picks.length === 0;
        text([["│", colors.border], gutter(idx), [`${mark(on)} `, on ? colors.band : colors.dim], [suggestion, colors.text], ["  Recommended", colors.green]], idx >= 0 ? { stop: idx } : {});
      }
      if (isOpen || (other !== "" && other !== suggestion)) {
        const idx = isOpen ? stopIndex("other", message.thread, question.key) : -1;
        const typed = other.trim() !== "" && other !== suggestion;
        text([["│", colors.border], gutter(idx), [`${mark(typed)} `, typed ? colors.band : colors.dim], [typed ? `Other: ${other}` : "Other…", typed ? colors.text : colors.dim]], idx >= 0 ? { stop: idx } : {});
      }
    }
    if (isOpen && draft.note !== "") for (const part of wrapText(`note: ${draft.note}`, inner)) bar([[part, colors.yellow]]);
    if (isOpen) {
      const canAccept = question.recommended !== undefined;
      bar([[`s ${draft.skipped ? "unskip" : "skip"} · n note${canAccept ? " · r accept recommended" : ""}`, colors.dim]]);
    }
    text([["└", colors.border]]);
  };

  for (const message of list) {
    text([["agent ", colors.band], [message.author, colors.text], [message.session !== null ? `  ${message.session.slice(0, 8)}` : "", colors.dim], [`  ${ageOf(message.at)}`, colors.dim],
      [`  ${message.state === "open" ? (message.unanswered.length > 0 ? `${message.unanswered.length} open` : "open") : message.state === "answered" ? "answered" : "closed"}`, message.state === "open" ? colors.yellow : colors.dim]]);
    const segments = splitBody(message.body);
    const placed = new Set(segments.flatMap((segment) => (segment.kind === "question" ? [segment.index] : [])));
    const card = (index: number): void => { const question = message.questions[index]; if (question !== undefined) cardLines(message, question, index + 1); };
    for (const segment of segments) {
      if (segment.kind === "markdown") for (const row of markdownRows(segment.text, inner)) lines.push({ row });
      else card(segment.index);
    }
    message.questions.forEach((_question, index) => { if (!placed.has(index)) card(index); });
    for (const attachment of message.attachments) text([["📎 ", colors.dim], [attachment.path, colors.dim]]);
    for (const reply of message.replies) {
      text([["  ↩ ", colors.cyan], [reply.author, colors.text], [` replied · ${ageOf(reply.at)}`, colors.dim]]);
      for (const entry of replyLines(message.questions, reply)) {
        for (const part of wrapText(`${entry.key.toUpperCase()}${entry.prompt === "" ? "" : ` ${entry.prompt}`}: ${entry.answer}`, inner - 4)) text([["    ", colors.dim], [part, colors.text]]);
      }
      if (reply.note !== undefined) for (const part of wrapText(reply.note, inner - 4)) text([["    ", colors.dim], [part, colors.text]]);
    }
    blank();
  }

  /* ---------------- window ---------------- */
  const rowsShown = Math.max(3, height - 4);
  const cursorLine = lines.findIndex((line) => line.stop === at && stops.length > 0);
  const anchorLine = lines.findIndex((line) => line.anchor === at && stops.length > 0);
  const target = anchorLine >= 0 && cursorLine >= 0 && cursorLine - anchorLine < rowsShown ? anchorLine : cursorLine;
  let start = Math.max(0, Math.min(scroll, Math.max(0, lines.length - rowsShown)));
  if (target >= 0) {
    if (target < start) start = target;
    else if (cursorLine >= start + rowsShown) start = cursorLine - rowsShown + 1;
  }
  useEffect(() => { if (scroll !== start) setScroll(start); });

  const view = lines.slice(start, start + rowsShown);
  const render = (line: Line, index: number): ReactNode => {
    const selected = line.stop !== undefined && line.stop === at;
    return (
      <box key={start + index} style={{ height: 1, flexShrink: 0 }} backgroundColor={selected ? colors.selection : colors.bg}>
        {line.row !== undefined ? <MarkdownRow row={line.row} /> : (
          <text>{(line.spans ?? []).map((span, i) => <span key={i} fg={span[1] ?? colors.text}>{span[0]}</span>)}</text>
        )}
      </box>
    );
  };
  const replyLine = store.note.trim() === "" ? "reply note: (m to add — goes with your answers)" : `reply note: ${store.note}`;

  return (
    <box style={{ flexDirection: "column", flexGrow: 1, paddingLeft: 1 }}>
      {error !== null ? <text fg={colors.red} content={` could not load the messages: ${error}`} /> : null}
      {messages === null && error === null ? <text fg={colors.dim} content=" loading…" /> : null}
      {messages !== null && messages.length === 0 ? <text fg={colors.dim} content=" no messages on this task" /> : null}
      <box style={{ flexDirection: "column", flexGrow: 1, overflow: "hidden" }}>{view.map(render)}</box>
      {newestOpen !== undefined ? (
        <box style={{ flexDirection: "column", flexShrink: 0 }}>
          <text><span fg={colors.dim}>{replyLine.slice(0, Math.max(10, width - 4))}</span></text>
          <text>
            <span fg={payloads.length > 0 ? colors.green : colors.dim}>{busy ? "sending…" : `S send ${payloads.length} repl${payloads.length === 1 ? "y" : "ies"}`}</span>
            <span fg={colors.dim}>{newestOpen.session !== null ? ` → session ${newestOpen.session.slice(0, 8)}` : " → the task's owner"}</span>
            {status === null ? null : <span fg={colors.yellow}>{`  ${status}`}</span>}
          </text>
        </box>
      ) : status === null ? null : <text fg={colors.yellow} content={` ${status}`} />}
      {edit !== null ? (
        <box style={{ height: 1, flexDirection: "row", flexShrink: 0 }}>
          <text fg={colors.yellow} content={`${edit.kind === "note" ? "note" : edit.kind === "reply" ? "reply" : "other"}> `} />
          <input
            focused={true}
            value={edit.value}
            onInput={(value: string) => setEdit((current) => (current === null ? current : { ...current, value }))}
            onSubmit={() => commitEdit(live.current.edit?.value ?? "")}
          />
        </box>
      ) : <text fg={colors.dim} content={` ${KEYS}`.slice(0, Math.max(10, width))} />}
    </box>
  );
};
