/**
 * The web Inbox's own model: the message and question shapes as they arrive (`message.list` /
 * `message.inbox`), the read markers (kept in this browser: the `inbox.*` verbs are read markers over
 * agent runs, not task messages), the per-question answer drafts and the one `message.answer` payload a
 * Send makes. The grouping and the answer-draft model (bodies, drafts, the Send payload) are shared with the TUI: `@tasks/surface/inbox`.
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
/* Bodies, drafts, the one Send, replies, ages: shared with the TUI     */
/* ------------------------------------------------------------------ */

export {
  EMPTY_DRAFT, acceptRecommended, ageOf, answerPayload, draftStatus, pickChoice, recommendedLabels, recommendedText, replyLines, splitBody, toggleSkip, typeOther,
  type BodySegment, type QuestionDraft,
} from "@tasks/surface/inbox";

export type AnswerParams = RpcParams<"message.answer">;
