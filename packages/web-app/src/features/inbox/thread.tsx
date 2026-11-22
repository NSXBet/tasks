/**
 * A task's conversation (plan D5: a thread is a task): every agent message in order, its markdown body with
 * the question cards in place of their blocks, the replies already sent under it, and one reply box with one
 * Send at the bottom. Send makes one `message.answer` per open message that has something to send (normally
 * one: the newest open message), carrying every answered card plus the note; the reply reaches the asking
 * session as its next prompt. Used by the Inbox's right pane and the task page's Messages section.
 *
 * Drafts (picks, Other words, notes, the reply box) live in memory per message, so switching rows in the
 * Inbox and coming back keeps them, as Plannotator keeps a reply draft.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { create } from "zustand";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { rpc } from "@/lib/rpc";
import { toast } from "@/store/toast";
import { Markdown } from "./markdown";
import { EMPTY_DRAFT, ageOf, answerPayload, replyLines, splitBody, type InboxMessage, type QuestionDraft } from "./model";
import { QuestionCard } from "./question-card";

interface DraftState {
  /** `<project>:<task>:<thread>` → question key → draft. */
  readonly cards: Readonly<Record<string, Readonly<Record<string, QuestionDraft>>>>;
  /** `<project>:<task>` → the reply box. */
  readonly notes: Readonly<Record<string, string>>;
  readonly setCard: (thread: string, key: string, draft: QuestionDraft) => void;
  readonly setNote: (task: string, note: string) => void;
  readonly clear: (task: string, threads: readonly string[]) => void;
}

export const useDrafts = create<DraftState>((set, get) => ({
  cards: {},
  notes: {},
  setCard: (thread, key, draft) => set({ cards: { ...get().cards, [thread]: { ...(get().cards[thread] ?? {}), [key]: draft } } }),
  setNote: (task, note) => set({ notes: { ...get().notes, [task]: note } }),
  clear: (task, threads) => {
    const cards = { ...get().cards };
    for (const thread of threads) delete cards[thread];
    const { [task]: _gone, ...notes } = get().notes;
    set({ cards, notes });
  },
}));

const stateBadge = (message: InboxMessage) =>
  message.state === "open"
    ? <Badge variant="open">{message.unanswered.length > 0 ? `${message.unanswered.length} open` : "open"}</Badge>
    : message.state === "answered" ? <Badge variant="sent">answered</Badge> : <Badge variant="res">closed</Badge>;

const MessageView = ({ project, task, message }: { readonly project: string; readonly task: string; readonly message: InboxMessage }) => {
  const draftKey = `${project}:${task}:${message.thread}`;
  const drafts = useDrafts((state) => state.cards[draftKey]) ?? {};
  const setCard = useDrafts((state) => state.setCard);
  const answered: Record<string, readonly string[] | string> = {};
  for (const reply of message.replies) Object.assign(answered, reply.answers ?? {});
  const segments = splitBody(message.body);
  const placed = new Set(segments.flatMap((segment) => (segment.kind === "question" ? [segment.index] : [])));
  const card = (index: number) => {
    const question = message.questions[index];
    if (question === undefined) return null;
    const open = message.state === "open" && message.unanswered.includes(question.key);
    return (
      <QuestionCard
        key={question.key}
        question={question}
        number={index + 1}
        total={message.questions.length}
        draft={drafts[question.key] ?? EMPTY_DRAFT}
        onDraft={(next) => setCard(draftKey, question.key, next)}
        readOnly={!open}
        sent={answered[question.key]}
      />
    );
  };
  return (
    <article className="rounded-lg border border-border bg-muted/30 p-4" data-testid="thread-message" data-thread={message.thread} data-state={message.state}>
      <header className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
        <span className="rounded bg-primary/15 px-1.5 py-0.5 font-semibold text-primary">agent</span>
        <span className="font-medium text-foreground">{message.author}</span>
        {message.session !== null ? <span title={`session ${message.session}`} className="truncate font-mono">{message.session.slice(0, 8)}</span> : null}
        <span title={message.at}>{ageOf(message.at)}</span>
        <span className="ml-auto">{stateBadge(message)}</span>
      </header>
      {segments.map((segment, index) => (segment.kind === "markdown" ? <Markdown key={`m${index}`} text={segment.text} /> : card(segment.index)))}
      {message.questions.map((_question, index) => (placed.has(index) ? null : card(index)))}
      {message.attachments.length > 0 ? (
        <ul className="mt-2 flex flex-wrap gap-2 text-xs" aria-label="attachments">
          {message.attachments.map((attachment) => (
            <li key={attachment.path}>
              {attachment.evidence !== undefined
                ? <a className="underline" href={`/api/issue/${encodeURIComponent(task)}/blob/${encodeURIComponent(attachment.evidence)}?project=${encodeURIComponent(project)}`} target="_blank" rel="noreferrer">📎 {attachment.path.split("/").pop()}</a>
                : <span>📎 {attachment.path}</span>}
            </li>
          ))}
        </ul>
      ) : null}
      {message.replies.map((reply) => (
        <section key={reply.commentId} className="mt-3 rounded-md border-l-2 border-primary/50 bg-background px-3 py-2 text-sm" data-testid="thread-reply">
          <header className="mb-1 text-xs text-muted-foreground"><b className="text-foreground">{reply.author}</b> replied · <span title={reply.at}>{ageOf(reply.at)}</span></header>
          {replyLines(message.questions, reply).map((line) => (
            <p key={line.key} className="m-0"><span className="font-semibold">{line.key.toUpperCase()}</span>{line.prompt !== "" ? <span className="text-muted-foreground"> {line.prompt}</span> : null}: {line.answer}</p>
          ))}
          {reply.note !== undefined ? <Markdown text={reply.note} className="doc-html mt-1" /> : null}
        </section>
      ))}
    </article>
  );
};

interface ThreadProps {
  readonly project: string;
  readonly task: string;
  readonly messages: readonly InboxMessage[];
  /** Called after a Send went through (the Inbox marks the row read). */
  readonly onSent?: () => void;
}

export const TaskThread = ({ project, task, messages, onSent }: ThreadProps) => {
  const client = useQueryClient();
  const taskKey = `${project}:${task}`;
  const note = useDrafts((state) => state.notes[taskKey] ?? "");
  const setNote = useDrafts((state) => state.setNote);
  const clear = useDrafts((state) => state.clear);
  const cards = useDrafts((state) => state.cards);
  const [busy, setBusy] = useState(false);
  const open = messages.filter((message) => message.state === "open");
  const newestOpen = open.at(-1);

  const payloads = open.flatMap((message) => {
    const payload = answerPayload(task, message, cards[`${taskKey}:${message.thread}`] ?? {}, message === newestOpen ? note : "");
    return payload === null ? [] : [payload];
  });
  const send = async (): Promise<void> => {
    if (busy || payloads.length === 0) return;
    setBusy(true);
    try {
      for (const payload of payloads) await rpc("message.answer", payload, { project });
      clear(taskKey, open.map((message) => `${taskKey}:${message.thread}`));
      toast(`Sent to the agent · ${task}`);
      onSent?.();
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "send failed", true);
    } finally {
      setBusy(false);
      await client.invalidateQueries({ queryKey: ["rpc"] });
    }
  };

  if (messages.length === 0) return <p className="text-sm text-muted-foreground">No messages on this task.</p>;
  return (
    <div className="flex flex-col gap-3" data-testid="task-thread">
      {messages.map((message) => <MessageView key={message.thread} project={project} task={task} message={message} />)}
      {newestOpen !== undefined ? (
        <form
          className="sticky bottom-0 flex flex-col gap-2 rounded-lg border border-border bg-background p-3 shadow-sm"
          onSubmit={(event) => { event.preventDefault(); void send(); }}
          data-testid="reply-box"
        >
          <Textarea
            aria-label="reply"
            placeholder="Reply to the agent… (your answers above go with it)"
            value={note}
            onChange={(event) => setNote(taskKey, event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } }}
            rows={3}
          />
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>{newestOpen.session !== null ? <>goes to session <code>{newestOpen.session.slice(0, 8)}</code> as its next prompt</> : "goes to the task's owner"}</span>
            <Button type="submit" size="sm" className="ml-auto" disabled={busy || payloads.length === 0}>{busy ? "Sending…" : "Send"} <kbd className="text-[10px] opacity-70">⌘↵</kbd></Button>
          </div>
        </form>
      ) : null}
    </div>
  );
};
