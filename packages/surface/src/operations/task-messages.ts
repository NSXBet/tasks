import type { Issue } from '@tasks/domain';
import { isBlobAttachment, issueId } from '@tasks/domain';
import type { IssueUnitOfWork } from '@tasks/application';
import type { SurfaceStore } from '../store.js';
import { getOrThrow } from '../store.js';
import { MessageError } from '../errors.js';
import { REVIEW_REGISTRY_KEY } from './review-comments.js';
import { attachEvidenceUow, type BlobContext } from './attachments.js';

/**
 * Task messages: an agent sends the person a message on a task, optionally
 * with questions (Plannotator's `:::question` blocks); the person answers in
 * one reply (picks, free text, a note); the answer goes back to the session
 * that asked (see `events/agent-deliveries.ts`, kind `answer`).
 *
 * Storage (plan D12): a message is a review thread with `kind: "message"` in
 * the task's `metadata.reviewThreads` registry, so it lives in the issue
 * record like every review comment. Its root comment (`tkr-<thread>`) holds
 * the markdown body, each reply (`tkr-<thread>:<n>`) a readable rendering of
 * the answer, both marked `wireUnknown.reviewThread` so `tk show` lists them
 * and no `note` event is derived. The structured parts sit on the registry
 * record (all optional, old threads untouched):
 *
 * - `kind: "message"`, `from: "agent"`, `session` (the asking session),
 *   `attachments: [{ path, evidence? }]`, `questions: MessageQuestion[]`;
 * - `replies: [{ commentId, author, at, answers?, note? }]` where `answers`
 *   maps a question key to the picked choice labels (`string[]`) or free text
 *   (`string`; on a choice question it reads as "Other").
 *
 * `filePath` is the placeholder {@link MESSAGE_FILE_PATH} so readers that
 * require a placement keep the record. Review listings (`comments.list`,
 * `review.thread.list`, comment counts) leave message threads out.
 */

export const MESSAGE_KIND = 'message';
export const MESSAGE_FILE_PATH = '(message)';

export type MessageQuestionKind = 'single' | 'multi' | 'text';

export interface MessageChoice {
  readonly label: string;
  readonly description?: string;
  /** Written `- [x]`: the agent marks it as already settled. */
  readonly settled?: boolean;
}

export interface MessageQuestion {
  /** `q1`, `q2`, … in the order the blocks appear in the message. */
  readonly key: string;
  readonly kind: MessageQuestionKind;
  readonly prompt: string;
  readonly context?: string;
  readonly choices?: readonly MessageChoice[];
  /** The `Recommended:` line as written (labels; `A, B and C` on a multi question). */
  readonly recommended?: string;
  /** `Stopped: <why>`: the agent cannot go on until this is answered. */
  readonly stopped?: string;
  /** `Holds up: <names>`: work that waits on the answer. */
  readonly holdsUp?: string;
}

/** Per question key: picked choice labels, or free text. */
export type MessageAnswers = Readonly<Record<string, readonly string[] | string>>;

export interface MessageReply {
  readonly commentId: string;
  readonly author: string;
  readonly at: string;
  readonly answers?: MessageAnswers;
  readonly note?: string;
}

export interface MessageAttachment {
  readonly path: string;
  /** Evidence blob id when the file was stored as evidence on the task. */
  readonly evidence?: string;
}

export type MessageState = 'open' | 'answered' | 'closed';

/** One message thread as the verbs and CLI see it. */
export interface TaskMessage {
  readonly task: string;
  readonly thread: string;
  readonly from: 'agent' | 'person';
  readonly author: string;
  readonly session: string | null;
  readonly at: string;
  readonly body: string;
  readonly attachments: readonly MessageAttachment[];
  readonly questions: readonly MessageQuestion[];
  readonly replies: readonly MessageReply[];
  readonly state: MessageState;
  /** Question keys no reply has answered yet. */
  readonly unanswered: readonly string[];
}

export interface TaskMessageCounts {
  readonly total: number;
  readonly open: number;
  readonly answered: number;
  /** Open questions across open messages. */
  readonly openQuestions: number;
}

export interface MessageSendInput {
  readonly body: string;
  readonly session?: string | undefined;
  readonly attachments?: readonly string[] | undefined;
}

export interface MessageAnswerInput {
  readonly answers?: Readonly<Record<string, readonly string[] | string>> | undefined;
  readonly note?: string | undefined;
}

/* ------------------------------------------------------------------ */
/* `:::question` parser (Plannotator's syntax, the subset tk keeps).   */
/* ------------------------------------------------------------------ */

const OPEN = /^:::(question(?:-multi|-text)?)\s*$/;
const CLOSE = /^:::\s*$/;
const FENCE = /^(```|~~~)/;
const CHOICE = /^[-*]\s+\[( |x|X)\]\s+(.*)$/;
const NEGATIVE = /^(?:no|none|n\/a|na|nothing|-+|—|–)\.?$/i;

/** `label — why` / `label - why` into its parts. */
const splitChoice = (text: string): { label: string; description?: string } => {
  const match = /\s+(?:—|–|-)\s+/.exec(text);
  if (match === null || match.index === 0) return { label: text.trim() };
  const label = text.slice(0, match.index).trim();
  const description = text.slice(match.index + match[0].length).trim();
  return description === '' ? { label } : { label, description };
};

const directive = (line: string, name: string): string | null => {
  const match = new RegExp(`^${name}:\\s*(.*)$`, 'i').exec(line);
  return match === null ? null : match[1]!.trim();
};

/**
 * The questions of a message body, in order (`q1`, `q2`, …). `:::question`
 * picks one choice, `:::question-multi` any number, `:::question-text` (or a
 * block without choices) takes free text. In a block: the first other line is
 * the prompt, later lines are context, `- [ ] label — why` are choices
 * (`- [x]` settled), and `Recommended:`, `Stopped:`, `Holds up:` are read once
 * (a negative `Stopped:` / `Holds up:` such as `none` is dropped). Blocks inside
 * code fences are ignored; an unclosed block runs to the end of the body.
 */
export const parseQuestionBlocks = (body: string): MessageQuestion[] => {
  const lines = body.split(/\r?\n/);
  const questions: MessageQuestion[] = [];
  let fence: string | null = null;
  let block: { kind: string; lines: string[] } | null = null;
  const flush = (): void => {
    if (block === null) return;
    const question = blockQuestion(block.kind, block.lines, `q${questions.length + 1}`);
    if (question !== null) questions.push(question);
    block = null;
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (block === null) {
      const fenceMatch = FENCE.exec(line);
      if (fenceMatch !== null) { fence = fence === null ? fenceMatch[1]! : fence === fenceMatch[1] ? null : fence; continue; }
      if (fence !== null) continue;
      const open = OPEN.exec(line);
      if (open !== null) block = { kind: open[1]!, lines: [] };
      continue;
    }
    if (CLOSE.test(line)) { flush(); continue; }
    block.lines.push(raw);
  }
  flush();
  return questions;
};

const blockQuestion = (directiveKind: string, lines: readonly string[], key: string): MessageQuestion | null => {
  let prompt: string | null = null;
  const context: string[] = [];
  const choices: MessageChoice[] = [];
  let recommended: string | undefined;
  let stopped: string | undefined;
  let holdsUp: string | undefined;
  for (const raw of lines) {
    const line = raw.trim();
    const rec = directive(line, 'Recommended');
    if (rec !== null) { if (rec !== '') recommended = rec; continue; }
    const stop = directive(line, 'Stopped');
    if (stop !== null) { if (stop !== '' && !NEGATIVE.test(stop)) stopped = stop; continue; }
    const holds = directive(line, 'Holds up');
    if (holds !== null) { if (holds !== '' && !NEGATIVE.test(holds)) holdsUp = holds; continue; }
    const choice = CHOICE.exec(line);
    if (choice !== null && prompt !== null) {
      const parts = splitChoice(choice[2]!);
      if (parts.label !== '') choices.push({ ...parts, ...(choice[1] === ' ' ? {} : { settled: true }) });
      continue;
    }
    if (prompt === null) { if (line !== '') prompt = line; continue; }
    context.push(raw);
  }
  if (prompt === null) return null;
  const text = context.join('\n').trim();
  const kind: MessageQuestionKind = directiveKind === 'question-text' || choices.length === 0 ? 'text' : directiveKind === 'question-multi' ? 'multi' : 'single';
  return {
    key,
    kind,
    prompt,
    ...(text === '' ? {} : { context: text }),
    ...(kind === 'text' ? {} : { choices }),
    ...(recommended === undefined ? {} : { recommended }),
    ...(stopped === undefined ? {} : { stopped }),
    ...(holdsUp === undefined ? {} : { holdsUp }),
  };
};

/** The labels a `Recommended:` line names on this question (`A, B and C` on multi). */
export const recommendedLabels = (question: MessageQuestion): readonly string[] => {
  if (question.recommended === undefined) return [];
  const labels = (question.choices ?? []).map((choice) => choice.label);
  const find = (text: string): string | undefined => labels.find((label) => label.toLowerCase() === text.trim().toLowerCase());
  const whole = find(question.recommended);
  if (whole !== undefined) return [whole];
  if (question.kind !== 'multi') return [];
  return question.recommended.split(/\s*,\s*|\s+and\s+/).map(find).filter((label): label is string => label !== undefined);
};

/* ------------------------------------------------------------------ */
/* Registry records (raw JSON, unknown fields preserved).               */
/* ------------------------------------------------------------------ */

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

const rawThreads = (metadata: Readonly<Record<string, unknown>>): Record<string, unknown>[] => {
  const registry = metadata[REVIEW_REGISTRY_KEY];
  if (!isObject(registry) || !Array.isArray(registry['threads'])) return [];
  return registry['threads'].filter(isObject);
};

/** True for a registry record that is a task message (not a review comment). */
export const isMessageThreadRecord = (record: Readonly<Record<string, unknown>>): boolean => record['kind'] === MESSAGE_KIND;

const readQuestions = (value: unknown): MessageQuestion[] => {
  if (!Array.isArray(value)) return [];
  const out: MessageQuestion[] = [];
  for (const entry of value) {
    if (!isObject(entry)) continue;
    const key = str(entry['key']);
    const prompt = str(entry['prompt']);
    const kind = entry['kind'] === 'single' || entry['kind'] === 'multi' || entry['kind'] === 'text' ? entry['kind'] : undefined;
    if (key === undefined || prompt === undefined || kind === undefined) continue;
    const choices = Array.isArray(entry['choices'])
      ? entry['choices'].filter(isObject).flatMap((choice): MessageChoice[] => {
        const label = str(choice['label']);
        if (label === undefined) return [];
        const description = str(choice['description']);
        return [{ label, ...(description === undefined ? {} : { description }), ...(choice['settled'] === true ? { settled: true } : {}) }];
      })
      : undefined;
    const context = str(entry['context']);
    const recommended = str(entry['recommended']);
    const stopped = str(entry['stopped']);
    const holdsUp = str(entry['holdsUp']);
    out.push({
      key, kind, prompt,
      ...(context === undefined ? {} : { context }),
      ...(choices === undefined ? {} : { choices }),
      ...(recommended === undefined ? {} : { recommended }),
      ...(stopped === undefined ? {} : { stopped }),
      ...(holdsUp === undefined ? {} : { holdsUp }),
    });
  }
  return out;
};

const readAnswers = (value: unknown): MessageAnswers | undefined => {
  if (!isObject(value)) return undefined;
  const out: Record<string, readonly string[] | string> = {};
  for (const [key, answer] of Object.entries(value)) {
    if (typeof answer === 'string') out[key] = answer;
    else if (Array.isArray(answer)) out[key] = answer.filter((pick): pick is string => typeof pick === 'string');
  }
  return out;
};

const readReplies = (value: unknown): MessageReply[] => {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).flatMap((entry): MessageReply[] => {
    const commentId = str(entry['commentId']);
    if (commentId === undefined) return [];
    const answers = readAnswers(entry['answers']);
    const note = str(entry['note']);
    return [{ commentId, author: str(entry['author']) ?? 'unknown', at: str(entry['at']) ?? '', ...(answers === undefined ? {} : { answers }), ...(note === undefined ? {} : { note }) }];
  });
};

const readAttachments = (value: unknown): MessageAttachment[] => {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): MessageAttachment[] => {
    if (typeof entry === 'string' && entry !== '') return [{ path: entry }];
    if (!isObject(entry)) return [];
    const path = str(entry['path']);
    if (path === undefined) return [];
    const evidence = str(entry['evidence']);
    return [{ path, ...(evidence === undefined ? {} : { evidence }) }];
  });
};

/** Strip the stored `[message] ` prefix from a root comment. */
const MESSAGE_PREFIX = '[message] ';
const ANSWER_PREFIX = '[answer] ';

/** The message view of one registry record, or null when it is not a message or its root comment is gone. */
export const messageOfRecord = (issue: Pick<Issue, 'id' | 'comments'>, record: Readonly<Record<string, unknown>>): TaskMessage | null => {
  if (!isMessageThreadRecord(record)) return null;
  const thread = str(record['id']);
  if (thread === undefined) return null;
  const root = issue.comments.find((comment) => comment.id === record['rootCommentId']);
  if (root === undefined) return null;
  const questions = readQuestions(record['questions']);
  const replies = readReplies(record['replies']);
  const answered = new Set<string>();
  for (const reply of replies) for (const key of Object.keys(reply.answers ?? {})) answered.add(key);
  const status = record['status'];
  const state: MessageState = replies.length > 0 ? 'answered' : status === 'resolved' || status === 'dismissed' ? 'closed' : 'open';
  return {
    task: issue.id,
    thread,
    from: record['from'] === 'person' ? 'person' : 'agent',
    author: root.author,
    session: str(record['session']) ?? null,
    at: root.createdAt instanceof Date ? root.createdAt.toISOString() : String(root.createdAt),
    body: root.text.startsWith(MESSAGE_PREFIX) ? root.text.slice(MESSAGE_PREFIX.length) : root.text,
    attachments: readAttachments(record['attachments']),
    questions,
    replies,
    state,
    unanswered: questions.filter((question) => !answered.has(question.key)).map((question) => question.key),
  };
};

/** Every message thread of a task, oldest first. Pure. */
export const taskMessages = (issue: Pick<Issue, 'id' | 'comments' | 'metadata'>): TaskMessage[] =>
  rawThreads(issue.metadata).map((record) => messageOfRecord(issue, record)).filter((message): message is TaskMessage => message !== null);

export const countMessages = (messages: readonly TaskMessage[]): TaskMessageCounts => {
  const open = messages.filter((message) => message.state === 'open');
  return {
    total: messages.length,
    open: open.length,
    answered: messages.filter((message) => message.state === 'answered').length,
    openQuestions: open.reduce((sum, message) => sum + message.unanswered.length, 0),
  };
};

/* ------------------------------------------------------------------ */
/* Answers: validation and the readable rendering.                     */
/* ------------------------------------------------------------------ */

/**
 * One pick resolved against a question's choices: the exact label, a
 * case-insensitive label, a 1-based number, or a unique case-insensitive
 * prefix. Null when nothing (or more than one choice) matches.
 */
export const resolveChoice = (question: MessageQuestion, pick: string): string | null => {
  const labels = (question.choices ?? []).map((choice) => choice.label);
  const wanted = pick.trim();
  if (labels.includes(wanted)) return wanted;
  const lower = wanted.toLowerCase();
  const caseless = labels.find((label) => label.toLowerCase() === lower);
  if (caseless !== undefined) return caseless;
  if (/^\d+$/.test(wanted)) {
    const index = Number(wanted) - 1;
    if (index >= 0 && index < labels.length) return labels[index]!;
  }
  const prefixed = labels.filter((label) => label.toLowerCase().startsWith(lower));
  return lower !== '' && prefixed.length === 1 ? prefixed[0]! : null;
};

/** Answers checked and normalized against the message's questions; throws a validation MessageError. */
export const normalizeAnswers = (message: Pick<TaskMessage, 'questions' | 'thread'>, answers: Readonly<Record<string, readonly string[] | string>>): Record<string, readonly string[] | string> => {
  const out: Record<string, readonly string[] | string> = {};
  for (const [key, value] of Object.entries(answers)) {
    const question = message.questions.find((entry) => entry.key === key);
    if (question === undefined) throw new MessageError(`invalid answer: message ${message.thread} has no question ${key} (expected ${message.questions.map((entry) => entry.key).join(', ') || 'no questions'})`);
    if (typeof value === 'string') {
      if (value.trim() === '') throw new MessageError(`invalid answer: ${key} requires text`);
      out[key] = value.trim();
      continue;
    }
    if (question.kind === 'text') throw new MessageError(`invalid answer: ${key} is a free-text question (expected text, not picks)`);
    if (value.length === 0) throw new MessageError(`invalid answer: ${key} requires a pick`);
    if (question.kind === 'single' && value.length > 1) throw new MessageError(`invalid answer: ${key} takes one pick (got ${value.length})`);
    const picks: string[] = [];
    for (const pick of value) {
      const label = resolveChoice(question, pick);
      if (label === null) throw new MessageError(`invalid answer: "${pick}" is not a choice of ${key} (expected one of: ${(question.choices ?? []).map((choice, index) => `${index + 1}) ${choice.label}`).join('; ')})`);
      if (!picks.includes(label)) picks.push(label);
    }
    out[key] = picks;
  }
  return out;
};

/** One answer as a short line: `A; B`, `Other: …`, or the free text. */
export const answerLine = (question: MessageQuestion | undefined, answer: readonly string[] | string): string => {
  if (typeof answer !== 'string') return answer.join('; ');
  return question !== undefined && question.kind !== 'text' ? `Other: ${answer}` : answer;
};

/** The readable reply comment text `tk show` lists. */
export const formatAnswerComment = (questions: readonly MessageQuestion[], answers: MessageAnswers | undefined, note: string | undefined): string => {
  const lines: string[] = [];
  for (const [key, answer] of Object.entries(answers ?? {})) {
    const question = questions.find((entry) => entry.key === key);
    lines.push(`${key.toUpperCase()}${question === undefined ? '' : ` ${question.prompt}`}: ${answerLine(question, answer)}`);
  }
  if (note !== undefined) lines.push(lines.length === 0 ? note : `Note: ${note}`);
  return `${ANSWER_PREFIX}${lines.join('\n')}`;
};

/* ------------------------------------------------------------------ */
/* Operations (inside the caller's transaction, plus store wrappers).  */
/* ------------------------------------------------------------------ */

type Uow = IssueUnitOfWork;

const freshThreadId = (taken: ReadonlySet<string>): string => {
  for (;;) {
    const candidate = `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (!taken.has(candidate)) return candidate;
  }
};

const withThreads = (metadata: Readonly<Record<string, unknown>>, threads: readonly Record<string, unknown>[]): Record<string, unknown> => {
  const registry = metadata[REVIEW_REGISTRY_KEY];
  return { ...metadata, [REVIEW_REGISTRY_KEY]: { ...(isObject(registry) ? registry : {}), version: 1, threads } };
};

const requireMessage = (issue: Issue, thread: string): { record: Record<string, unknown>; message: TaskMessage } => {
  const record = rawThreads(issue.metadata).find((entry) => entry['id'] === thread);
  if (record === undefined || !isMessageThreadRecord(record)) throw new MessageError(`not found: message ${thread} on ${issue.id}`);
  const message = messageOfRecord(issue, record);
  if (message === null) throw new MessageError(`not found: message ${thread} on ${issue.id} (its comment is gone)`);
  return { record, message };
};

export interface MessageContext extends BlobContext {
  readonly actor: string;
}

/**
 * Sends a message on a task: a new message thread whose root comment is the
 * markdown body, with its `:::question` blocks parsed into questions. Each
 * attachment path is stored as evidence on the task (bytes copied, the path
 * kept) and listed on the message. Returns the message.
 */
export const messageSendUow = async (uow: Uow, ctx: MessageContext, id: string, input: MessageSendInput): Promise<TaskMessage> => {
  const body = input.body.trim();
  if (body === '') throw new MessageError('message requires body');
  const session = input.session?.trim() || undefined;
  const questions = parseQuestionBlocks(body);
  let issue = await getOrThrow(uow, id);
  const attachments: MessageAttachment[] = [];
  const paths = (input.attachments ?? []).filter((path) => path.trim() !== '');
  if (paths.length > 0) {
    issue = await attachEvidenceUow(uow, ctx, id, paths);
    for (const path of paths) {
      const name = path.split(/[\\/]/).at(-1) ?? path;
      const blob = issue.attachments.find((attachment) => isBlobAttachment(attachment) && attachment.kind === 'evidence' && attachment.name === name);
      attachments.push({ path, ...(blob !== undefined && isBlobAttachment(blob) ? { evidence: blob.id } : {}) });
    }
  }
  const threads = rawThreads(issue.metadata);
  const thread = freshThreadId(new Set(threads.map((entry) => String(entry['id']))));
  const rootCommentId = `tkr-${thread}`;
  const record: Record<string, unknown> = {
    id: thread,
    kind: MESSAGE_KIND,
    filePath: MESSAGE_FILE_PATH,
    rootCommentId,
    replyCommentIds: [],
    resolved: false,
    status: 'open',
    editedAtByCommentId: {},
    from: 'agent',
    ...(session === undefined ? {} : { session }),
    ...(attachments.length === 0 ? {} : { attachments: attachments.map((entry) => ({ ...entry })) }),
    ...(questions.length === 0 ? {} : { questions: questions.map((question) => JSON.parse(JSON.stringify(question)) as Record<string, unknown>) }),
    replies: [],
  };
  const now = new Date();
  const comments = [...issue.comments, { id: rootCommentId, issueId: issueId(issue.id), author: ctx.actor, text: `${MESSAGE_PREFIX}${body}`, createdAt: now, wireUnknown: { reviewThread: thread } }];
  const saved = await uow.save({ ...issue, metadata: withThreads(issue.metadata, [...threads, record]) as Issue['metadata'], comments, commentCount: comments.length, updatedAt: now });
  if (!saved.ok) throw new MessageError('message send failed');
  return requireMessage(await getOrThrow(uow, id), thread).message;
};

/** A task's messages, oldest first, with counts. */
export const messageListUow = async (uow: Uow, id: string): Promise<{ readonly messages: readonly TaskMessage[]; readonly counts: TaskMessageCounts }> => {
  const messages = taskMessages(await getOrThrow(uow, id));
  return { messages, counts: countMessages(messages) };
};

/**
 * Answers a message: one reply carrying answers to one or more of its
 * questions and/or a note. Picks are resolved against the choices (label,
 * number, unique prefix); text on a choice question reads as "Other". The
 * message becomes `answered`; the reply is what the asking session receives.
 */
export const messageAnswerUow = async (uow: Uow, actor: string, id: string, thread: string, input: MessageAnswerInput): Promise<TaskMessage> => {
  const issue = await getOrThrow(uow, id);
  const { record, message } = requireMessage(issue, thread);
  const answers = normalizeAnswers(message, input.answers ?? {});
  const note = input.note?.trim() || undefined;
  if (Object.keys(answers).length === 0 && note === undefined) throw new MessageError('answer requires at least one answer or a note');
  const replyIds = Array.isArray(record['replyCommentIds']) ? record['replyCommentIds'].filter((value): value is string => typeof value === 'string') : [];
  const commentId = `tkr-${thread}:${replyIds.length + 1}`;
  const now = new Date();
  const reply = { commentId, author: actor, at: now.toISOString(), ...(Object.keys(answers).length === 0 ? {} : { answers: { ...answers } }), ...(note === undefined ? {} : { note }) };
  const priorReplies = Array.isArray(record['replies']) ? record['replies'] : [];
  const next: Record<string, unknown> = { ...record, replyCommentIds: [...replyIds, commentId], replies: [...priorReplies, reply], status: 'resolved', resolved: true, resolvedAt: now.toISOString(), resolvedBy: actor };
  const threads = rawThreads(issue.metadata).map((entry) => (entry === record ? next : entry));
  const comments = [...issue.comments, { id: commentId, issueId: issueId(issue.id), author: actor, text: formatAnswerComment(message.questions, answers, note), createdAt: now, wireUnknown: { reviewThread: thread } }];
  const saved = await uow.save({ ...issue, metadata: withThreads(issue.metadata, threads) as Issue['metadata'], comments, commentCount: comments.length, updatedAt: now });
  if (!saved.ok) throw new MessageError('answer failed');
  return requireMessage(await getOrThrow(uow, id), thread).message;
};

/** An open message as an Inbox row: `id` is the task id, so `mergeFanoutLists` qualifies it `<key>:<task>`. */
export interface OpenMessageRow extends TaskMessage {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  /** The message's send time, for the cross-project sort (newest first). */
  readonly updatedAt: string;
}

/** Which messages {@link openMessages} lists. */
export interface OpenMessagesOptions {
  /** Also open messages that ask nothing (plain `tk say` messages). */
  readonly all?: boolean;
  /** Also answered messages (the person's reply is the last word): the Inbox's Sent group. */
  readonly answered?: boolean;
}

/**
 * Open agent messages across the given tasks (closed tasks left out), newest
 * first: by default only those that still ask something; `all` also lists open
 * plain messages, `answered` also answered ones (their `updatedAt` is the last
 * reply's time).
 */
export const openMessages = (issues: readonly Issue[], options: OpenMessagesOptions = {}): OpenMessageRow[] => {
  const rows: OpenMessageRow[] = [];
  for (const issue of issues) {
    if (issue.status === 'closed') continue;
    for (const message of taskMessages(issue)) {
      if (message.from !== 'agent') continue;
      if (message.state === 'answered') {
        if (options.answered === true) rows.push({ ...message, id: issue.id, title: issue.title, status: issue.status, updatedAt: message.replies.at(-1)?.at ?? message.at });
        continue;
      }
      if (message.state !== 'open') continue;
      if (options.all !== true && message.unanswered.length === 0) continue;
      rows.push({ ...message, id: issue.id, title: issue.title, status: issue.status, updatedAt: message.at });
    }
  }
  return rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
};

export const messageSend = (store: SurfaceStore, id: string, input: MessageSendInput) =>
  store.transact((uow) => messageSendUow(uow, { actor: store.actor, root: store.root, tasksDir: store.tasksDir }, id, input));

export const messageList = (store: SurfaceStore, id: string) => store.transact((uow) => messageListUow(uow, id));

export const messageAnswer = (store: SurfaceStore, id: string, thread: string, input: MessageAnswerInput) =>
  store.transact((uow) => messageAnswerUow(uow, store.actor, id, thread, input));

export const messageInbox = (store: SurfaceStore, options: OpenMessagesOptions = {}) => store.transact(async (uow) => {
  const page = await uow.list({ limit: 100_000 });
  if (!page.ok) throw new MessageError('list failed');
  return openMessages(page.value.items, options);
});
