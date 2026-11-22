/**
 * The web Inbox's own model: the message and question shapes as they arrive (`message.list` /
 * `message.inbox`), the read markers (kept in this browser: the `inbox.*` verbs are read markers over
 * agent runs, not task messages), the per-question answer drafts and the one `message.answer` payload a
 * Send makes. The grouping itself (rows, groups, order) is shared with the TUI: `@tasks/surface/inbox`.
 */
import { create } from "zustand";
import type { RpcParams, RpcResult } from "@/lib/rpc";

export type InboxMessage = RpcResult<"message.list">["messages"][number];
export type InboxQuestion = InboxMessage["questions"][number];
export type InboxReply = InboxMessage["replies"][number];

/* ------------------------------------------------------------------ */
/* Read markers                                                        */
/* ------------------------------------------------------------------ */

export const SEEN_KEY = "tk.web.inbox.seen";

const loadSeen = (): Record<string, string> => {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    const parsed: unknown = raw === null ? {} : JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch { return {}; }
};

const saveSeen = (seen: Readonly<Record<string, string>>): void => {
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* storage blocked: kept for this page only */ }
};

interface SeenState {
  /** `<key>:<id>` → ISO time the row was last looked at. */
  readonly seen: Readonly<Record<string, string>>;
  /** Marks a row read up to `at` (never moves a marker back). */
  readonly markSeen: (qualifiedId: string, at: string) => void;
  /** Takes the look back: the row reads as unread again. */
  readonly markUnread: (qualifiedId: string) => void;
}

export const useInboxSeen = create<SeenState>((set, get) => ({
  seen: loadSeen(),
  markSeen: (qualifiedId, at) => {
    const current = get().seen[qualifiedId];
    if (current !== undefined && current >= at) return;
    const seen = { ...get().seen, [qualifiedId]: at };
    saveSeen(seen);
    set({ seen });
  },
  markUnread: (qualifiedId) => {
    if (get().seen[qualifiedId] === undefined) return;
    const { [qualifiedId]: _dropped, ...rest } = get().seen;
    saveSeen(rest);
    set({ seen: rest });
  },
}));

/* ------------------------------------------------------------------ */
/* Message bodies: markdown with question blocks in place               */
/* ------------------------------------------------------------------ */

export type BodySegment = { readonly kind: "markdown"; readonly text: string } | { readonly kind: "question"; readonly index: number };

const OPEN = /^:::(question(?:-multi|-text)?)\s*$/;
const CLOSE = /^:::\s*$/;
const FENCE = /^(```|~~~)/;

/**
 * Splits a message body into markdown runs and question blocks, in order, with the server parser's rules
 * (`parseQuestionBlocks` in `@tasks/surface`): blocks inside code fences are prose, an unclosed block runs
 * to the end. The n-th block is question n-1 of the message (`q<n>`); a card is drawn in its place.
 */
export const splitBody = (body: string): BodySegment[] => {
  const segments: BodySegment[] = [];
  let prose: string[] = [];
  let fence: string | null = null;
  let inBlock = false;
  let index = 0;
  const flushProse = (): void => {
    const text = prose.join("\n").trim();
    if (text !== "") segments.push({ kind: "markdown", text });
    prose = [];
  };
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (inBlock) {
      if (CLOSE.test(line)) inBlock = false;
      continue;
    }
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch !== null) fence = fence === null ? fenceMatch[1]! : fence === fenceMatch[1] ? null : fence;
    if (fence === null && fenceMatch === null && OPEN.test(line)) {
      flushProse();
      segments.push({ kind: "question", index });
      index += 1;
      inBlock = true;
      continue;
    }
    prose.push(raw);
  }
  flushProse();
  return segments;
};

/* ------------------------------------------------------------------ */
/* Recommended answers                                                 */
/* ------------------------------------------------------------------ */

/** The choice labels a `Recommended:` line names (`A, B and C` on a multi question); the server's `recommendedLabels`. */
export const recommendedLabels = (question: InboxQuestion): readonly string[] => {
  if (question.recommended === undefined) return [];
  const labels = (question.choices ?? []).map((choice) => choice.label);
  const find = (text: string): string | undefined => labels.find((label) => label.toLowerCase() === text.trim().toLowerCase());
  const whole = find(question.recommended);
  if (whole !== undefined) return [whole];
  if (question.kind !== "multi") return [];
  return question.recommended.split(/\s*,\s*|\s+and\s+/).map(find).filter((label): label is string => label !== undefined);
};

/** A recommended answer that names none of the choices (or a text question's): drawn as its own row, sent as "Other". */
export const recommendedText = (question: InboxQuestion): string | null =>
  question.recommended !== undefined && recommendedLabels(question).length === 0 ? question.recommended : null;

/* ------------------------------------------------------------------ */
/* Drafts and the one Send                                             */
/* ------------------------------------------------------------------ */

/** What the person has put on one card and not sent. */
export interface QuestionDraft {
  readonly picks: readonly string[];
  /** "Other…" words on a choice question, the answer on a text question. */
  readonly other: string;
  /** The card's own note ("Add note"). */
  readonly note: string;
  readonly skipped: boolean;
}

export const EMPTY_DRAFT: QuestionDraft = { picks: [], other: "", note: "", skipped: false };

/** The card's status tag, as Plannotator's: Answered (picked or typed), Skipped, else Open. */
export const draftStatus = (draft: QuestionDraft): "open" | "answered" | "skipped" => {
  if (draft.skipped) return "skipped";
  return draft.picks.length > 0 || draft.other.trim() !== "" ? "answered" : "open";
};

/** One pick on a card: a radio replaces, a checkbox toggles; a pick takes back a Skip. */
export const pickChoice = (question: InboxQuestion, draft: QuestionDraft, label: string, on: boolean): QuestionDraft => {
  if (question.kind === "single") return { ...draft, picks: on ? [label] : [], other: on ? "" : draft.other, skipped: false };
  const picks = on ? (draft.picks.includes(label) ? draft.picks : [...draft.picks, label]) : draft.picks.filter((pick) => pick !== label);
  return { ...draft, picks, skipped: false };
};

/** "Other…" words: on a single question they replace the pick (one answer). */
export const typeOther = (question: InboxQuestion, draft: QuestionDraft, text: string): QuestionDraft =>
  question.kind === "single" && text.trim() !== "" ? { ...draft, picks: [], other: text, skipped: false } : { ...draft, other: text, skipped: text.trim() === "" ? draft.skipped : false };

/** Accept recommended: the labels the `Recommended:` line names, else its words as the Other answer. */
export const acceptRecommended = (question: InboxQuestion, draft: QuestionDraft): QuestionDraft => {
  const labels = recommendedLabels(question);
  if (labels.length > 0) return { ...draft, picks: labels, other: "", skipped: false };
  const text = recommendedText(question);
  return text === null ? draft : { ...draft, picks: [], other: text, skipped: false };
};

export type AnswerParams = RpcParams<"message.answer">;

/**
 * The one `message.answer` a Send makes for a message: every answered card (picks as labels, text on a text
 * question or as "Other" on a choice question), skipped and untouched cards left out, plus one note that
 * carries the person's words and each card's own note (`Q2 note: …`) and, on a multi question with both
 * picks and Other words, those words (`Q3 other: …`: one answer is picks or text, not both). Null when there
 * is nothing to send.
 */
export const answerPayload = (
  task: string,
  message: Pick<InboxMessage, "thread" | "questions" | "unanswered">,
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
    if (question.kind === "text") {
      if (other !== "") answers[question.key] = other;
      continue;
    }
    if (draft.picks.length > 0) {
      answers[question.key] = [...draft.picks];
      if (other !== "") extra.push(`${label} other: ${other}`);
    } else if (other !== "") {
      answers[question.key] = other;
    }
  }
  const words = [note.trim(), ...extra].filter((part) => part !== "").join("\n\n");
  if (Object.keys(answers).length === 0 && words === "") return null;
  return { id: task, thread: message.thread, ...(Object.keys(answers).length === 0 ? {} : { answers }), ...(words === "" ? {} : { note: words }) };
};

/** `Q1 Which way?: Left` lines of a sent reply (what the agent received), for the thread's earlier replies. */
export const replyLines = (questions: readonly InboxQuestion[], reply: InboxReply): readonly { readonly key: string; readonly prompt: string; readonly answer: string }[] =>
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
