import { readCursor, writeCursor } from './cursors.js';
import { appendEvents, readEvents, type TaskEvent } from './log.js';

/**
 * Deliveries for an agent session: what a reviewer did to the tasks an
 * agent session handed over, and the person's answers to the messages it sent, read straight from the workspace event log
 * (`.tasks/events.jsonl`), so a session-side integration (the Claude Code
 * plugin) can put it in front of that session as its next prompt.
 *
 * A task belongs to a session from that session's latest `tk finish` on it
 * (the `task.status` line carrying `data.session`) or latest gated annotator
 * (a `gate` open event, see {@link recordGate}) until another session
 * finishes it. Delivered, for tasks the session owns at the time of the event:
 *
 * - `comment`: a review comment moved to `sent` ("send to agent");
 * - `approved` / `rejected`: a status change to that verdict;
 * - `note`: a plain task comment addressed to the agent: its text starts with
 *   `@agent` (`tk comment <id> --to-agent "…"`, the `toAgent` flag of the
 *   `issue.comment` verb, or typed by hand in any comment box). Delivered with
 *   the marker stripped.
 *
 * And, whoever owns the task, to the session that sent the message:
 *
 * - `answer`: the person's reply to a task message (`tk ask` / `tk say`,
 *   verb `message.send`): the questions with the picked choices or text, and
 *   the note (`task.comment` lines of kind `answer`, see `events/derive.ts`).
 *   A message sent without a session falls back to the task's owner.
 *
 * - A review comment sent on a document placed at `tk:reply:<session>:<uuid>`
 *   (notes on an agent's last reply, read from its transcript) goes to the
 *   session it names, not the finishing session.
 *
 * Exactly-once rides a per-session read cursor in `<tasksDir>/cursors.json`
 * (subscriber `agent:<session>`): `pending` lists events past it, `ack`
 * advances it once the batch went in. Pure reads otherwise; nothing here
 * writes the log.
 */

export type AgentDeliveryKind = 'comment' | 'approved' | 'rejected' | 'note' | 'answer' | 'gate';

export type GateDecisionKind = 'approved' | 'annotated' | 'dismissed';

/**
 * The annotator's approval gate (`tk annotate --gate --session <sid>`), as
 * `task.comment` events of kind `gate` on the task:
 *
 * - `open`: the session that asked for the review owns the task's deliveries
 *   from here on (like a `tk finish --session`), so the notes sent and the
 *   verdict reach it even when it never finished the task;
 * - `decision`: how the review ended — `approved` (the status event follows
 *   alongside, with the unsent notes sent first), `annotated`, `dismissed`.
 *   Delivered as kind `gate`; a dismissal is recorded but never delivered.
 */
export const recordGate = async (
  tasksDir: string,
  input: { readonly task: string; readonly session: string; readonly phase: 'open'; readonly gate?: boolean } | { readonly task: string; readonly session: string; readonly phase: 'decision'; readonly decision: GateDecisionKind },
  actor: string,
): Promise<void> => {
  const data = input.phase === 'open'
    ? { kind: 'gate', phase: 'open', session: input.session, gate: input.gate === true, author: actor, body: `annotator opened${input.gate === true ? ' (gated)' : ''}` }
    : { kind: 'gate', phase: 'decision', session: input.session, decision: input.decision, author: actor, body: `annotator gate: ${input.decision}` };
  await appendEvents(tasksDir, [{ task: input.task, type: 'task.comment', data }], { actor, session: input.session });
};

/** The marker that addresses a plain task comment to the agent that finished the task. */
export const AGENT_NOTE_MARKER = '@agent';

/** The text of a comment addressed to the agent without the marker, or null when it is not addressed to it. */
export const agentNoteBody = (text: string): string | null => {
  const match = /^\s*@agent\b[:,]?\s*/i.exec(text);
  return match === null ? null : text.slice(match[0].length).trim();
};

/** `body` addressed to the agent (the marker, once). */
export const addressToAgent = (body: string): string => (agentNoteBody(body) !== null ? body : `${AGENT_NOTE_MARKER} ${body}`);

/** Thread placement of notes on an agent's last reply (the TUI's `annotate --last`): `tk:reply:<session>:<message uuid>`. */
export const REPLY_PATH_PREFIX = 'tk:reply:';

export const replyPath = (session: string, messageId: string): string => `${REPLY_PATH_PREFIX}${session}:${messageId}`;

/** The session a reply path names, or null when it is not a reply path. */
export const replySessionOf = (path: string | null | undefined): string | null => {
  if (typeof path !== 'string' || !path.startsWith(REPLY_PATH_PREFIX)) return null;
  const session = path.slice(REPLY_PATH_PREFIX.length).split(':')[0] ?? '';
  return session === '' ? null : session;
};

export interface AgentDelivery {
  readonly seq: number;
  readonly task: string;
  readonly kind: AgentDeliveryKind;
  readonly at: string;
  readonly actor: string;
  /** Present for `comment` and `note` (a note has no file or line). */
  readonly comment?: {
    readonly id: string;
    readonly file: string | null;
    readonly line: number | null;
    readonly location: string | null;
    readonly body: string;
    /** Present for a note on a quote of a document (the annotator): delivered as numbered feedback. */
    readonly annotation?: AgentDeliveryAnnotation;
  };
  /** Present for `answer`: the message answered and the reply. */
  readonly answer?: AgentAnswer;
  /** Present for `gate`: how the annotator's gated review ended. */
  readonly gate?: { readonly decision: 'approved' | 'annotated' };
}

/** One question of an answered message, with what the person answered (null: unanswered). */
export interface AgentAnswerQuestion {
  readonly key: string;
  readonly kind: string;
  readonly prompt: string;
  readonly choices?: readonly string[];
  readonly recommended?: string;
  readonly answer: readonly string[] | string | null;
}

export interface AgentAnswer {
  readonly thread: string;
  /** The reply's comment id. */
  readonly comment: string;
  /** The message's markdown body (clipped). */
  readonly message: string;
  readonly questions: readonly AgentAnswerQuestion[];
  readonly note: string | null;
}

/** A quote-anchored review comment: its kind, the quoted source text, and its last line (null: one line). */
export interface AgentDeliveryAnnotation {
  readonly kind: 'comment' | 'looks_good' | 'delete';
  readonly quote: string;
  readonly endLine: number | null;
  /** A note on diff lines: the side they are on (`old` | `new`); absent for a quote of a document. */
  readonly side?: 'old' | 'new';
  /** A diff note on a whole file or the whole change (no quote). */
  readonly scope?: 'file' | 'change';
}

const annotationOf = (value: unknown): AgentDeliveryAnnotation | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record['quote'] !== 'string') return null;
  const scope = record['scope'] === 'file' || record['scope'] === 'change' ? record['scope'] : undefined;
  if (record['quote'] === '' && scope === undefined) return null;
  const kind = record['kind'];
  const side = record['side'] === 'old' || record['side'] === 'new' ? record['side'] : undefined;
  return {
    kind: kind === 'looks_good' || kind === 'delete' ? kind : 'comment',
    quote: record['quote'],
    endLine: typeof record['endLine'] === 'number' ? record['endLine'] : null,
    ...(side === undefined ? {} : { side }),
    ...(scope === undefined ? {} : { scope }),
  };
};

export interface AgentDeliveries {
  readonly session: string;
  /** The session's cursor in this workspace before this read (0 when none). */
  readonly cursor: number;
  /** Undelivered items, oldest first. Ack the last item's seq once they went in. */
  readonly items: readonly AgentDelivery[];
}

export const agentSubscriber = (session: string): string => `agent:${session}`;

const str = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** The delivery an event is for the session that owns its task, or null. Exported for tests. */
export const deliveryOf = (event: TaskEvent): AgentDelivery | null => {
  if (event.task === undefined) return null;
  const base = { seq: event.seq, task: event.task, at: event.ts, actor: event.actor };
  if (event.type === 'task.comment' && event.data['kind'] === 'gate') {
    const decision = event.data['decision'];
    return event.data['phase'] === 'decision' && (decision === 'approved' || decision === 'annotated') ? { ...base, kind: 'gate', gate: { decision } } : null;
  }
  if (event.type === 'task.status') {
    const to = event.data['to'];
    if ((to === 'approved' || to === 'rejected') && event.data['from'] !== to) return { ...base, kind: to };
    return null;
  }
  if (event.type === 'task.comment' && event.data['kind'] === 'review' && event.data['to'] === 'sent') {
    const line = event.data['line'];
    const annotation = annotationOf(event.data['annotation']);
    return {
      ...base,
      kind: 'comment',
      comment: {
        id: str(event.data['comment']) ?? str(event.data['commentId']) ?? '',
        file: str(event.data['file']),
        line: typeof line === 'number' ? line : null,
        location: str(event.data['location']),
        body: typeof event.data['body'] === 'string' ? event.data['body'] : '',
        ...(annotation === null ? {} : { annotation }),
      },
    };
  }
  if (event.type === 'task.comment' && event.data['kind'] === 'note' && typeof event.data['body'] === 'string') {
    const body = agentNoteBody(event.data['body']);
    if (body === null) return null;
    return { ...base, kind: 'note', comment: { id: str(event.data['comment']) ?? '', file: null, line: null, location: null, body } };
  }
  if (event.type === 'task.comment' && event.data['kind'] === 'answer') {
    const questions = Array.isArray(event.data['questions']) ? event.data['questions'] : [];
    return {
      ...base,
      actor: str(event.data['author']) ?? event.actor,
      kind: 'answer',
      answer: {
        thread: str(event.data['thread']) ?? '',
        comment: str(event.data['comment']) ?? '',
        message: typeof event.data['message'] === 'string' ? event.data['message'] : '',
        questions: questions.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null && !Array.isArray(entry)).map((entry) => {
          const answer = entry['answer'];
          return {
            key: str(entry['key']) ?? '',
            kind: str(entry['kind']) ?? 'text',
            prompt: typeof entry['prompt'] === 'string' ? entry['prompt'] : '',
            ...(Array.isArray(entry['choices']) ? { choices: entry['choices'].filter((choice): choice is string => typeof choice === 'string') } : {}),
            ...(typeof entry['recommended'] === 'string' ? { recommended: entry['recommended'] } : {}),
            answer: typeof answer === 'string' ? answer : Array.isArray(answer) ? answer.filter((pick): pick is string => typeof pick === 'string') : null,
          };
        }),
        note: str(event.data['note']),
      },
    };
  }
  return null;
};

/** The finish session an event records (`tk finish` stamps `data.session` on its `task.status` line), or null. */
const finishSessionOf = (event: TaskEvent): string | null =>
  event.type === 'task.status' && event.data['to'] === 'ready-to-review' ? str(event.data['session'])
    : event.type === 'task.comment' && event.data['kind'] === 'gate' && event.data['phase'] === 'open' ? str(event.data['session']) : null;

/** Pure: the deliveries for `session` in `events` (file order) past `cursor`. */
export const selectDeliveries = (events: readonly TaskEvent[], session: string, cursor: number): AgentDelivery[] => {
  const owner = new Map<string, string>();
  const items: AgentDelivery[] = [];
  for (const event of events) {
    const finishedBy = finishSessionOf(event);
    if (finishedBy !== null && event.task !== undefined) {
      owner.set(event.task, finishedBy);
      continue;
    }
    if (event.seq <= cursor || event.task === undefined) continue;
    // An answer goes to the session that asked (the task's owner when the message named none); the rest to the owner.
    const asker = event.type === 'task.comment' && event.data['kind'] === 'answer' ? str(event.data['session']) : null;
    // Notes on a session's last reply (`tk:reply:<session>:…`) go to that session, whoever finished the task.
    const replied = event.type === 'task.comment' && event.data['kind'] === 'review' && event.data['to'] === 'sent' ? replySessionOf(str(event.data['file'])) : null;
    if ((replied ?? asker ?? owner.get(event.task)) !== session) continue;
    const delivery = deliveryOf(event);
    if (delivery !== null) items.push(delivery);
  }
  return items;
};

/** Undelivered items (review, answers) for `session` in one workspace. */
export const pendingAgentDeliveries = async (tasksDir: string, session: string): Promise<AgentDeliveries> => {
  const cursor = (await readCursor(tasksDir, agentSubscriber(session))) ?? 0;
  const items = selectDeliveries(await readEvents(tasksDir), session, cursor);
  return { session, cursor, items };
};

/** Marks everything up to `seq` delivered for `session` in this workspace. Never moves the cursor back. */
export const ackAgentDeliveries = async (tasksDir: string, session: string, seq: number): Promise<{ readonly session: string; readonly cursor: number }> => {
  const current = (await readCursor(tasksDir, agentSubscriber(session))) ?? 0;
  if (seq > current) await writeCursor(tasksDir, agentSubscriber(session), seq);
  return { session, cursor: Math.max(seq, current) };
};
