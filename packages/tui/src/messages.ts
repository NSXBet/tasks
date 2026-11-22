/**
 * The TUI's message model, the counterpart of the web Inbox's `model.ts`
 * (`packages/web-app/src/features/inbox/model.ts`): body splitting, the
 * per-card answer drafts and the one `message.answer` payload a Send makes,
 * the earlier replies as the agent received them, ages, and the small local
 * read-marker file. The grouping itself is shared: `@tasks/surface`
 * (`buildMessageInbox`, `messageGroup`, `INBOX_GROUPS`).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { registryDir, type MessageReply, type MessageQuestion, type TaskMessage } from "@tasks/surface";

export type Message = TaskMessage;
export type Question = MessageQuestion;

/** The `message.answer` params a Send makes. */
export interface AnswerParams {
  readonly id: string;
  readonly thread: string;
  readonly answers?: Record<string, string[] | string>;
  readonly note?: string;
}

/* ------------------------------------------------------------------ */
/* Read markers: <state dir>/tui-inbox-seen.json                        */
/* ------------------------------------------------------------------ */

export const seenPath = (env: NodeJS.ProcessEnv = process.env): string => join(registryDir(env), "tui-inbox-seen.json");

/** `<key>:<id>` → ISO time the row was last looked at. Unreadable file: nothing seen. */
export const loadSeen = (path: string = seenPath()): Record<string, string> => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch { return {}; }
};

export const saveSeen = (seen: Readonly<Record<string, string>>, path: string = seenPath()): void => {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(seen));
    renameSync(temp, path);
  } catch { /* state dir not writable: kept for this session only */ }
};

/* ------------------------------------------------------------------ */
/* Message bodies                                                       */
/* ------------------------------------------------------------------ */

export type BodySegment = { readonly kind: "markdown"; readonly text: string } | { readonly kind: "question"; readonly index: number };

const OPEN = /^:::(question(?:-multi|-text)?)\s*$/;
const CLOSE = /^:::\s*$/;
const FENCE = /^(```|~~~)/;

/** Markdown runs and question blocks in order, with the server parser's rules (the n-th block is `q<n>`). */
export const splitBody = (body: string): BodySegment[] => {
  const segments: BodySegment[] = [];
  let prose: string[] = [];
  let fence: string | null = null;
  let inBlock = false;
  let index = 0;
  const flush = (): void => {
    const text = prose.join("\n").trim();
    if (text !== "") segments.push({ kind: "markdown", text });
    prose = [];
  };
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (inBlock) { if (CLOSE.test(line)) inBlock = false; continue; }
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch !== null) fence = fence === null ? fenceMatch[1]! : fence === fenceMatch[1] ? null : fence;
    if (fence === null && fenceMatch === null && OPEN.test(line)) {
      flush();
      segments.push({ kind: "question", index });
      index += 1;
      inBlock = true;
      continue;
    }
    prose.push(raw);
  }
  flush();
  return segments;
};

/* ------------------------------------------------------------------ */
/* Recommended answers and drafts                                       */
/* ------------------------------------------------------------------ */

/** The choice labels a `Recommended:` line names (`A, B and C` on a multi question). */
export const recommendedLabels = (question: Question): readonly string[] => {
  if (question.recommended === undefined) return [];
  const labels = (question.choices ?? []).map((choice) => choice.label);
  const find = (text: string): string | undefined => labels.find((label) => label.toLowerCase() === text.trim().toLowerCase());
  const whole = find(question.recommended);
  if (whole !== undefined) return [whole];
  if (question.kind !== "multi") return [];
  return question.recommended.split(/\s*,\s*|\s+and\s+/).map(find).filter((label): label is string => label !== undefined);
};

/** A recommended answer that names none of the choices (or a text question's). */
export const recommendedText = (question: Question): string | null =>
  question.recommended !== undefined && recommendedLabels(question).length === 0 ? question.recommended : null;

export interface QuestionDraft {
  readonly picks: readonly string[];
  /** "Other" words on a choice question, the answer on a text question. */
  readonly other: string;
  readonly note: string;
  readonly skipped: boolean;
}

export const EMPTY_DRAFT: QuestionDraft = { picks: [], other: "", note: "", skipped: false };

export const draftStatus = (draft: QuestionDraft): "open" | "answered" | "skipped" =>
  draft.skipped ? "skipped" : draft.picks.length > 0 || draft.other.trim() !== "" ? "answered" : "open";

/** One pick: a radio replaces, a checkbox toggles; a pick takes back a Skip. */
export const pickChoice = (question: Question, draft: QuestionDraft, label: string, on: boolean): QuestionDraft => {
  if (question.kind === "single") return { ...draft, picks: on ? [label] : [], other: on ? "" : draft.other, skipped: false };
  const picks = on ? (draft.picks.includes(label) ? draft.picks : [...draft.picks, label]) : draft.picks.filter((pick) => pick !== label);
  return { ...draft, picks, skipped: false };
};

/** "Other" words: on a single question they replace the pick (one answer). */
export const typeOther = (question: Question, draft: QuestionDraft, text: string): QuestionDraft =>
  question.kind === "single" && text.trim() !== "" ? { ...draft, picks: [], other: text, skipped: false } : { ...draft, other: text, skipped: text.trim() === "" ? draft.skipped : false };

export const acceptRecommended = (question: Question, draft: QuestionDraft): QuestionDraft => {
  const labels = recommendedLabels(question);
  if (labels.length > 0) return { ...draft, picks: labels, other: "", skipped: false };
  const text = recommendedText(question);
  return text === null ? draft : { ...draft, picks: [], other: text, skipped: false };
};

export const toggleSkip = (draft: QuestionDraft): QuestionDraft =>
  draft.skipped ? { ...draft, skipped: false } : { ...draft, picks: [], other: "", skipped: true };

/** The one `message.answer` a Send makes for a message (same rules as the web's `answerPayload`); null when there is nothing to send. */
export const answerPayload = (
  task: string,
  message: Pick<Message, "thread" | "questions" | "unanswered">,
  drafts: Readonly<Record<string, QuestionDraft>>,
  note: string,
): AnswerParams | null => {
  const answers: Record<string, string[] | string> = {};
  const extra: string[] = [];
  for (const question of message.questions) {
    const draft = drafts[question.key];
    if (draft === undefined || !message.unanswered.includes(question.key)) continue;
    const label = question.key.toUpperCase();
    if (draft.note.trim() !== "") extra.push(`${label} note: ${draft.note.trim()}`);
    if (draft.skipped) continue;
    const other = draft.other.trim();
    if (question.kind === "text") { if (other !== "") answers[question.key] = other; continue; }
    if (draft.picks.length > 0) {
      answers[question.key] = [...draft.picks];
      if (other !== "") extra.push(`${label} other: ${other}`);
    } else if (other !== "") answers[question.key] = other;
  }
  const words = [note.trim(), ...extra].filter((part) => part !== "").join("\n\n");
  if (Object.keys(answers).length === 0 && words === "") return null;
  return { id: task, thread: message.thread, ...(Object.keys(answers).length === 0 ? {} : { answers }), ...(words === "" ? {} : { note: words }) };
};

/** `Q1 Which way?: Left` lines of a sent reply. */
export const replyLines = (questions: readonly Question[], reply: MessageReply): readonly { readonly key: string; readonly prompt: string; readonly answer: string }[] =>
  Object.entries(reply.answers ?? {}).map(([key, answer]) => {
    const question = questions.find((entry) => entry.key === key);
    const text = typeof answer === "string" ? (question !== undefined && question.kind !== "text" ? `Other: ${answer}` : answer) : answer.join("; ");
    return { key, prompt: question?.prompt ?? "", answer: text };
  });

/** `3m`, `5h`, `2d`: a row's age. */
export const ageOf = (iso: string | null, now: number = Date.now()): string => {
  if (iso === null) return "";
  const ms = now - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "";
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
};

/** Word-wraps plain text to `width` columns (long words are cut). */
export const wrapText = (text: string, width: number): string[] => {
  const out: string[] = [];
  const w = Math.max(4, width);
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter((part) => part !== "")) {
      let rest = word;
      while (rest.length > w) {
        if (line !== "") { out.push(line); line = ""; }
        out.push(rest.slice(0, w));
        rest = rest.slice(w);
      }
      if (line === "") line = rest;
      else if (line.length + 1 + rest.length <= w) line += ` ${rest}`;
      else { out.push(line); line = rest; }
    }
    out.push(line);
  }
  return out;
};

/* ------------------------------------------------------------------ */
/* Where the cursor can stand                                           */
/* ------------------------------------------------------------------ */

/** One stop of the thread's cursor: a choice, the recommended-text row, or the Other / text field of an open card. */
export type Stop =
  | { readonly kind: "choice"; readonly thread: string; readonly key: string; readonly label: string }
  | { readonly kind: "suggest"; readonly thread: string; readonly key: string }
  | { readonly kind: "other"; readonly thread: string; readonly key: string };

export const stopsOf = (messages: readonly Message[]): Stop[] => {
  const stops: Stop[] = [];
  for (const message of messages) {
    if (message.state !== "open") continue;
    for (const question of message.questions) {
      if (!message.unanswered.includes(question.key)) continue;
      if (question.kind !== "text") {
        for (const choice of question.choices ?? []) stops.push({ kind: "choice", thread: message.thread, key: question.key, label: choice.label });
        if (recommendedText(question) !== null) stops.push({ kind: "suggest", thread: message.thread, key: question.key });
      }
      stops.push({ kind: "other", thread: message.thread, key: question.key });
    }
  }
  return stops;
};
