/**
 * The TUI's message model, the counterpart of the web Inbox's `model.ts`
 * (`packages/web-app/src/features/inbox/model.ts`): the small local
 * read-marker file, text wrapping and the cursor stops. Everything else (body
 * splitting, the per-card answer drafts, the one `message.answer` payload a Send
 * makes, replies, ages) and the grouping are shared: `@tasks/surface`
 * (`answer-draft.ts`, `buildMessageInbox`, `messageGroup`, `INBOX_GROUPS`).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { recommendedText, registryDir, type AnswerPayload, type MessageQuestion, type TaskMessage } from "@tasks/surface";

export type Message = TaskMessage;
export type Question = MessageQuestion;

/** The `message.answer` params a Send makes. */
export type AnswerParams = AnswerPayload;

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
/* Bodies, drafts, the one Send, replies, ages: shared with the web     */
/* ------------------------------------------------------------------ */

export {
  EMPTY_DRAFT, acceptRecommended, ageOf, answerPayload, draftStatus, pickChoice, recommendedLabels, recommendedText, replyLines, splitBody, toggleSkip, typeOther,
  type BodySegment, type QuestionDraft,
} from "@tasks/surface";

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
