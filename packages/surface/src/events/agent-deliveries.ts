import { readCursor, writeCursor } from './cursors.js';
import { readEvents, type TaskEvent } from './log.js';

/**
 * Review deliveries for an agent session: what a reviewer did to the tasks an
 * agent session handed over, read straight from the workspace event log
 * (`.tasks/events.jsonl`), so a session-side integration (the Claude Code
 * plugin) can put it in front of that session as its next prompt.
 *
 * A task belongs to a session from that session's latest `tk finish` on it
 * (the `task.status` line carrying `data.session`) until another session
 * finishes it. Delivered, for tasks the session owns at the time of the event:
 *
 * - `comment`: a review comment moved to `sent` ("send to agent");
 * - `approved` / `rejected`: a status change to that verdict;
 * - `note`: a plain task comment addressed to the agent: its text starts with
 *   `@agent` (`tk comment <id> --to-agent "…"`, the `toAgent` flag of the
 *   `issue.comment` verb, or typed by hand in any comment box). Delivered with
 *   the marker stripped.
 *
 * Exactly-once rides a per-session read cursor in `<tasksDir>/cursors.json`
 * (subscriber `agent:<session>`): `pending` lists events past it, `ack`
 * advances it once the batch went in. Pure reads otherwise; nothing here
 * writes the log.
 */

export type AgentDeliveryKind = 'comment' | 'approved' | 'rejected' | 'note';

/** The marker that addresses a plain task comment to the agent that finished the task. */
export const AGENT_NOTE_MARKER = '@agent';

/** The text of a comment addressed to the agent without the marker, or null when it is not addressed to it. */
export const agentNoteBody = (text: string): string | null => {
  const match = /^\s*@agent\b[:,]?\s*/i.exec(text);
  return match === null ? null : text.slice(match[0].length).trim();
};

/** `body` addressed to the agent (the marker, once). */
export const addressToAgent = (body: string): string => (agentNoteBody(body) !== null ? body : `${AGENT_NOTE_MARKER} ${body}`);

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
  };
}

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
  if (event.type === 'task.status') {
    const to = event.data['to'];
    if ((to === 'approved' || to === 'rejected') && event.data['from'] !== to) return { ...base, kind: to };
    return null;
  }
  if (event.type === 'task.comment' && event.data['kind'] === 'review' && event.data['to'] === 'sent') {
    const line = event.data['line'];
    return {
      ...base,
      kind: 'comment',
      comment: {
        id: str(event.data['comment']) ?? str(event.data['commentId']) ?? '',
        file: str(event.data['file']),
        line: typeof line === 'number' ? line : null,
        location: str(event.data['location']),
        body: typeof event.data['body'] === 'string' ? event.data['body'] : '',
      },
    };
  }
  if (event.type === 'task.comment' && event.data['kind'] === 'note' && typeof event.data['body'] === 'string') {
    const body = agentNoteBody(event.data['body']);
    if (body === null) return null;
    return { ...base, kind: 'note', comment: { id: str(event.data['comment']) ?? '', file: null, line: null, location: null, body } };
  }
  return null;
};

/** The finish session an event records (`tk finish` stamps `data.session` on its `task.status` line), or null. */
const finishSessionOf = (event: TaskEvent): string | null =>
  event.type === 'task.status' && event.data['to'] === 'ready-to-review' ? str(event.data['session']) : null;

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
    if (event.seq <= cursor || event.task === undefined || owner.get(event.task) !== session) continue;
    const delivery = deliveryOf(event);
    if (delivery !== null) items.push(delivery);
  }
  return items;
};

/** Undelivered review items for `session` in one workspace. */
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
