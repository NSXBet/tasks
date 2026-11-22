/**
 * The review wake: what a reviewer does in tk (review comments sent to the
 * agent, approve, reject) arrives in the Claude Code session that finished the
 * task as its next prompt, as Plannotator's Inbox reply wake does; so does the
 * person's answer to a message or questions the session sent on a task
 * (`tk ask` / `tk say`), as "Answers to your questions".
 *
 * Mechanism (copied from Plannotator's `apps/hook/hooks/mod/inbox.ts`, adapted):
 *
 * - A tick (every few seconds, `$.clock.every`) long-polls
 *   `tk deliveries --session <sid> --wait N --json` while the session is idle.
 *   That command asks the per-user tk daemon (spawned if needed) for
 *   `agent.deliveries` across every registered project: events on tasks whose
 *   latest `tk finish --session` is this session, past this session's cursor.
 * - Items found while a turn runs wait here: `$.prompt.submit` never folds
 *   into a running turn and a queued prompt cannot be withdrawn, so delivery
 *   happens when the session is idle (the next `turn.complete` ticks at once).
 * - Before submitting, the batch is read again (another process may have
 *   delivered it) and claimed once across processes with `mkdir` per project
 *   batch (`<project key>-<last seq>`): exactly one Claude Code process on the
 *   session submits it.
 * - ONE prompt per batch (`formatPrompt`), then `tk deliveries ack` per project
 *   advances the session's cursor in that project's `.tasks/cursors.json`, so
 *   nothing is listed again. A prompt the engine dropped (`{ drop }`) gives
 *   the claims back and is retried on a later tick; a failed ack is retried
 *   every tick (the claim keeps it from being submitted twice meanwhile).
 *
 * Pure logic over a {@link Host}: register.ts builds one from `$`, the tests
 * from memory.
 */

export interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface Host {
  /** `$.process.run`: a host command by argv (no shell). */
  run(argv: readonly string[], init?: { readonly timeoutMs?: number }): Promise<RunResult>;
  /** `$.prompt.submit`: resolves `null` once the prompt went in, or the engine's drop reason. */
  submit(text: string): Promise<string | null>;
  /** A line for the debug log / transcript notice; never the model. */
  log(text: string): void;
}

export interface DeliveryComment {
  readonly id: string;
  readonly file: string | null;
  readonly line: number | null;
  readonly location: string | null;
  readonly body: string;
  /** A note on a quote of a document (tk's annotator): delivered as numbered feedback. */
  readonly annotation?: DeliveryAnnotation;
}

/** One question of an answered message; `answer` is the picked labels, free text, or null (unanswered). */
export interface DeliveryAnswerQuestion {
  readonly key: string;
  readonly kind: string;
  readonly prompt: string;
  readonly choices?: readonly string[];
  readonly recommended?: string;
  readonly answer: readonly string[] | string | null;
}

export interface DeliveryAnswer {
  readonly thread: string;
  readonly comment: string;
  readonly message: string;
  readonly questions: readonly DeliveryAnswerQuestion[];
  readonly note: string | null;
}

export interface DeliveryAnnotation {
  readonly kind: 'comment' | 'looks_good' | 'delete';
  readonly quote: string;
  readonly endLine: number | null;
  /** A note on diff lines: the side they are on; absent for a quote of a document. */
  readonly side?: 'old' | 'new';
  /** A diff note on a whole file or the whole change (it has no quote). */
  readonly scope?: 'file' | 'change';
}

/*
 * Numbered feedback, Plannotator's export shape (plannotator-tui `export.rs`).
 * A byte-identical copy of `packages/review/src/core/annotate/feedback.ts`:
 * the plugin is installed on its own, so it cannot import the workspace
 * (plugins/claude/test/deliver.test.ts pins the two together).
 */

export const ANNOTATION_DEFAULT_BODY = { looks_good: 'Looks good.', delete: "I don't want this." } as const;

export interface FeedbackEntry {
  readonly kind: 'comment' | 'looks_good' | 'delete';
  readonly quote: string;
  readonly body: string;
  readonly lines: { readonly line: number; readonly endLine: number } | null;
}

const fenced = (text: string): string => {
  const longest = Math.max(0, ...text.split(/[^`]+/).map((run) => run.length));
  const fence = '`'.repeat(Math.max(2, longest) + 1);
  return `${fence}\n${text}\n${fence}\n`;
};
const singleLine = (text: string): string => text.split(/\s+/).filter((word) => word !== '').join(' ');
const quoteLines = (text: string): string => text.replace(/\n/g, '\n> ');

/** One `## Annotation N (line X)` section. */
export const feedbackEntry = (number: number, entry: FeedbackEntry): string => {
  const label = entry.lines === null ? '' : entry.lines.line === entry.lines.endLine ? ` (line ${entry.lines.line})` : ` (lines ${entry.lines.line}–${entry.lines.endLine})`;
  const out = [`## Annotation ${number}${label}`];
  const body = entry.body.trim();
  if (entry.kind === 'delete') {
    out.push('Remove this:', fenced(entry.quote).trimEnd(), `> ${body === '' ? ANNOTATION_DEFAULT_BODY.delete : quoteLines(body)}`);
  } else if (entry.kind === 'looks_good') {
    out.push(`Looks good: "${singleLine(entry.quote)}"`);
    if (body !== '' && body !== ANNOTATION_DEFAULT_BODY.looks_good) out.push(`> ${quoteLines(body)}`);
  } else {
    out.push(`Comment on: "${singleLine(entry.quote)}"`, `> ${quoteLines(body)}`);
  }
  return out.join('\n');
};

/** `# Annotations on <name>` and its numbered entries. */
export const annotationFeedback = (name: string, entries: readonly FeedbackEntry[]): string => {
  if (entries.length === 0) return 'No annotations.';
  return `# Annotations on ${name}\n\n${entries.map((entry, index) => `${feedbackEntry(index + 1, entry)}\n\n`).join('')}`;
};

/*
 * Diff feedback, Plannotator's code-review export (plannotator-tui `export.rs`);
 * a byte-identical copy of `diffFeedback` in the shared feedback.ts.
 */

export interface DiffFeedbackEntry {
  readonly kind: 'comment' | 'looks_good' | 'delete';
  readonly scope: 'line' | 'file' | 'change';
  readonly path: string;
  readonly side: 'old' | 'new';
  readonly line: number | null;
  readonly endLine: number | null;
  readonly quote: string;
  readonly body: string;
}

export const DIFF_HIGHLIGHT_MAX_LINES = 40;

const escapeLine = (text: string): string => text.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

const diffFence = (code: string): string => {
  const longest = Math.max(0, ...code.split(/[^`]+/).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${code}\n${fence}`;
};

const diffBody = (entry: DiffFeedbackEntry): string => {
  const body = entry.body.trim();
  if (entry.kind === 'looks_good') return body === '' ? ANNOTATION_DEFAULT_BODY.looks_good : body;
  if (entry.kind === 'delete') return body === '' ? ANNOTATION_DEFAULT_BODY.delete : body;
  return body;
};

const diffLineNote = (entry: DiffFeedbackEntry): string[] => {
  const line = entry.line ?? 1;
  const last = entry.endLine ?? line;
  const out = [`### ${last > line ? `Lines ${line}-${last}` : `Line ${line}`} (${entry.side})`];
  const body = diffBody(entry);
  if (body !== '') out.push(body);
  if (entry.quote !== '') {
    const lines = entry.quote.split('\n');
    const shown = lines.slice(0, DIFF_HIGHLIGHT_MAX_LINES).join('\n');
    out.push('', entry.kind === 'delete' ? '**Remove this:**' : '**Highlighted text:**', diffFence(shown));
    if (lines.length > DIFF_HIGHLIGHT_MAX_LINES) out.push(`_(${lines.length - DIFF_HIGHLIGHT_MAX_LINES} more lines not shown)_`);
  }
  return out;
};

export const diffFeedback = (diff: string, entries: readonly DiffFeedbackEntry[]): string => {
  if (entries.length === 0) return '# Code Review\n\nNo feedback provided.';
  const out = ['# Code Review Feedback', '', `**Diff:** ${escapeLine(diff)}`, ''];
  const general = entries.filter((entry) => entry.scope === 'change');
  if (general.length > 0) {
    out.push('## Global comments', '');
    for (const entry of general) out.push(diffBody(entry), '');
  }
  const paths = [...new Set(entries.filter((entry) => entry.scope !== 'change').map((entry) => entry.path))].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  for (const path of paths) {
    out.push(`## ${escapeLine(path)}`, '');
    const here = entries.filter((entry) => entry.scope !== 'change' && entry.path === path);
    for (const entry of here.filter((item) => item.scope === 'file')) out.push('### File Comment', diffBody(entry), '');
    for (const entry of here.filter((item) => item.scope !== 'file').sort((left, right) => (left.line ?? 0) - (right.line ?? 0))) out.push(...diffLineNote(entry), '');
  }
  return out.join('\n');
};

/*
 * The approval gate's texts, Plannotator's (plannotator-tui `gate.rs`). A
 * byte-identical copy of `packages/review/src/core/annotate/gate.ts`
 * (plugins/claude/test/deliver.test.ts pins the two together).
 */

export const GATE_APPROVED = 'The user approved.';

export const approvalMessage = (feedback: string, context: string): string => {
  const notes = feedback.trimEnd();
  if (notes.trim() === '') return GATE_APPROVED;
  const where = context === '' ? '' : `${context}\n\n`;
  return `# Approved with Notes\n\nThe artifact is approved. The notes below are non-blocking guidance, not a request for another revision.\n\n${where}${notes}\n\nDo not revise or reopen the artifact solely because of these notes unless the user explicitly requests it. Carry the notes into subsequent work where applicable.`;
};

/** The thread placement tk's annotator uses for a task's description. */
export const DESCRIPTION_PATH = 'tk:description';

/** Thread placement of notes on a session's last reply (`tk-tui annotate --last`): `tk:reply:<session>:<message uuid>`. */
export const REPLY_PATH_PREFIX = 'tk:reply:';
const isReplyPath = (file: string | null): boolean => file !== null && file.startsWith(REPLY_PATH_PREFIX);

/** Quote-anchored comments as one `# Annotations on <document>` block per document, in arrival order. */
const annotationBlocks = (task: string, comments: readonly Delivery[]): string[] => {
  const byFile = new Map<string, Delivery[]>();
  // Notes on diff lines, a file or the whole change (a side / scope on the annotation) read as one code review.
  const isDiff = (item: Delivery): boolean => item.comment!.annotation!.side !== undefined || item.comment!.annotation!.scope !== undefined;
  const diff = comments.filter(isDiff);
  const blocks: string[] = [];
  if (diff.length > 0) {
    blocks.push(diffFeedback(`the changes of ${task}`, diff.map((item): DiffFeedbackEntry => {
      const comment = item.comment!;
      const annotation = comment.annotation!;
      const scope = annotation.scope ?? 'line';
      return {
        kind: annotation.kind,
        scope,
        path: comment.file ?? '',
        side: annotation.side ?? 'new',
        line: comment.line,
        endLine: annotation.endLine ?? comment.line,
        quote: annotation.quote,
        body: comment.body,
      };
    })).trimEnd());
  }
  for (const item of comments.filter((entry) => !isDiff(entry))) {
    const key = item.comment!.file ?? '';
    byFile.set(key, [...(byFile.get(key) ?? []), item]);
  }
  return [...blocks, ...[...byFile.entries()].map(([file, items]) => annotationFeedback(
    isReplyPath(file) ? 'your last reply' : file === DESCRIPTION_PATH ? `the description of ${task}` : file === '' ? task : file,
    items.map((item) => {
      const comment = item.comment!;
      const annotation = comment.annotation!;
      return {
        kind: annotation.kind,
        quote: annotation.quote,
        body: comment.body,
        lines: comment.line === null ? null : { line: comment.line, endLine: annotation.endLine ?? comment.line },
      };
    }),
  ).trimEnd())];
};

export interface Delivery {
  readonly project: { readonly key: string; readonly path: string };
  readonly seq: number;
  readonly task: string;
  /** `answer` comes from tk with verbs 16; older tk never sends it. */
  readonly kind: 'comment' | 'approved' | 'rejected' | 'note' | 'answer' | 'gate';
  readonly at: string;
  readonly actor: string;
  readonly comment?: DeliveryComment;
  readonly answer?: DeliveryAnswer;
  /** The annotator's approval gate (`tk annotate --gate`, verbs 18): how the review ended. */
  readonly gate?: { readonly decision: 'approved' | 'annotated' };
}

export interface WakeOptions {
  readonly session: string;
  /** The session's folder: commands for tasks in that project need no `-C`. */
  readonly cwd: string;
  /** argv prefix that runs tk, e.g. `['tk']`. */
  readonly tk: readonly string[];
  /** Where per-session delivery claims live (mkdir locks). */
  readonly claimsDir: string;
  /** Long-poll length in seconds while idle. */
  readonly waitSec: number;
}

const BODY_MAX = 600;

const clip = (text: string): string => {
  const flat = text.trim();
  return flat.length > BODY_MAX ? `${flat.slice(0, BODY_MAX)}…` : flat;
};

const where = (comment: DeliveryComment): string =>
  comment.location ?? (comment.file !== null ? (comment.line !== null ? `${comment.file}:${comment.line}` : comment.file) : 'general');

/** `tk` with `-C <project>` unless the project is the session's own folder. */
const tkIn = (project: Delivery['project'], cwd: string): string => (project.path === cwd ? 'tk' : `tk -C ${project.path}`);

/** Groups by project then task, keeping first-seen order (items arrive oldest first per project). */
const byTask = (items: readonly Delivery[]): Delivery[][] => {
  const groups = new Map<string, Delivery[]>();
  for (const item of items) {
    const key = `${item.project.path}\u0000${item.task}`;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
};

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The labels a `Recommended:` line names (`A, B and C` on a multi question), matched to the choices. */
const recommendedLabels = (question: DeliveryAnswerQuestion): string[] => {
  if (question.recommended === undefined) return [];
  const choices = question.choices ?? [];
  const find = (text: string): string | undefined => choices.find((label) => label.toLowerCase() === text.trim().toLowerCase());
  const whole = find(question.recommended);
  if (whole !== undefined) return [whole];
  return question.recommended.split(/\s*,\s*|\s+and\s+/).map(find).filter((label): label is string => label !== undefined);
};

/** The message's own words, without its `:::question` blocks (those come back as the answers). */
const messageProse = (body: string): string => {
  const kept: string[] = [];
  let inBlock = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*:::question/.test(line)) { inBlock = true; continue; }
    if (inBlock) { if (/^\s*:::\s*$/.test(line)) inBlock = false; continue; }
    kept.push(line);
  }
  return kept.join('\n').trim();
};

/**
 * One reply to a task message, Plannotator style: the person's note first,
 * then "Answers to your questions" (`### Q<n>. <prompt>` with `Answer: …`,
 * marked `(your recommendation)` when the pick is yours; several picks as a
 * list; free text quoted; text on a choice question as `Other: …`), then the
 * questions left unanswered.
 */
export const formatAnswer = (item: Delivery): string[] => {
  const answer = item.answer!;
  const lines: string[] = [];
  const prose = messageProse(answer.message);
  if (prose !== '') lines.push(`Your message: ${clip(oneLine(prose))}`);
  if (answer.note !== null && answer.note.trim() !== '') {
    const note = answer.note.trim();
    lines.push(/\r?\n/.test(note) ? `${item.actor} wrote:\n> ${note.replace(/\r?\n/g, '\n> ')}` : `${item.actor} wrote: ${note}`);
  }
  const answered = answer.questions.filter((question) => question.answer !== null);
  const unanswered = answer.questions.filter((question) => question.answer === null);
  if (answered.length > 0) {
    lines.push('', 'Answers to your questions:');
    for (const question of answered) {
      const number = answer.questions.indexOf(question) + 1;
      lines.push('', `### Q${number}. ${oneLine(question.prompt)}`);
      const value = question.answer!;
      if (typeof value === 'string') {
        if (question.kind === 'text' || (question.choices ?? []).length === 0) lines.push(`Answer:\n> ${value.trim().replace(/\r?\n/g, '\n> ')}`);
        else lines.push(`Answer: Other: ${oneLine(value)}`);
        continue;
      }
      const recommended = recommendedLabels(question);
      const yours = recommended.length > 0 && recommended.length === value.length && value.every((pick) => recommended.includes(pick));
      const mark = yours ? ' (your recommendation)' : '';
      if (value.length === 1) lines.push(`Answer: ${oneLine(value[0]!)}${mark}`);
      else lines.push(`Answer${mark}:`, ...value.map((pick) => `- ${oneLine(pick)}`));
    }
  }
  if (unanswered.length > 0) {
    lines.push('', 'Unanswered:');
    for (const question of unanswered) lines.push(`- Q${answer.questions.indexOf(question) + 1}. ${oneLine(question.prompt)}`);
  }
  return lines;
};

/** The one prompt a batch becomes. */
export const formatPrompt = (items: readonly Delivery[], session: string, cwd: string): string => {
  const sections: string[] = [];
  const answers = items.filter((item) => item.kind === 'answer' && item.answer !== undefined);
  for (const item of answers) {
    const tk = tkIn(item.project, cwd);
    const lines = [`Answer on ${item.task} (project ${item.project.key}) from ${item.actor}, to your message ${item.answer!.thread}.`, ...formatAnswer(item)];
    lines.push('', `Go on with the work on ${item.task} with these answers. To ask again: \`${tk} ask ${item.task} --session ${session}\` (questions) or \`${tk} say ${item.task} --session ${session}\` (a message), then end your turn; \`${tk} messages ${item.task}\` shows the thread.`);
    sections.push(lines.join('\n'));
  }
  for (const group of byTask(items.filter((item) => item.kind !== 'answer'))) {
    const first = group[0]!;
    const { task, project } = first;
    const tk = tkIn(project, cwd);
    const comments = group.filter((item) => item.kind === 'comment' && item.comment !== undefined);
    const notes = group.filter((item) => item.kind === 'note' && item.comment !== undefined);
    const verdict = group.filter((item) => item.kind === 'approved' || item.kind === 'rejected').at(-1);
    // A gated review (`tk annotate --gate`) ends in one decision: Plannotator's texts, nothing else.
    const gate = group.filter((item) => item.kind === 'gate' && item.gate !== undefined).at(-1);
    if (gate !== undefined) {
      const annotated = comments.filter((item) => item.comment!.annotation !== undefined);
      const plain = comments.filter((item) => item.comment!.annotation === undefined);
      const feedback = [
        ...annotationBlocks(task, annotated),
        ...(plain.length === 0 ? [] : [plain.map((item, index) => `${index + 1}) ${where(item.comment!)} — ${clip(item.comment!.body)}`).join('\n')]),
      ].join('\n\n');
      const file = annotated[0]?.comment?.file ?? null;
      const context = file === null || file === '' ? `Task: ${task}` : file === DESCRIPTION_PATH ? `Task: ${task} (description)` : `File: ${file}`;
      if (gate.gate!.decision === 'approved') sections.push(approvalMessage(feedback, context));
      else if (feedback !== '') sections.push(feedback);
      continue;
    }
    const onlyNotes = comments.length === 0 && verdict === undefined;
    const head = onlyNotes ? `Note on ${task} (project ${project.key}).` : `Review on ${task} (project ${project.key})${verdict ? `: ${verdict.kind} by ${verdict.actor}` : ''}.`;
    const lines = [head];
    if (notes.length > 0) {
      lines.push(`${notes.length === 1 ? 'A note' : `${notes.length} notes`} addressed to you:`);
      notes.forEach((item, index) => lines.push(`${notes.length === 1 ? '-' : `${index + 1})`} ${item.actor}: ${clip(item.comment!.body)}`));
    }
    if (onlyNotes) {
      lines.push(`Act on it; \`${tk} show ${task}\` has the task record. If it changes the work, commit in the task worktree and \`${tk} finish ${task} --session ${session}\` again.`);
      sections.push(lines.join('\n'));
      continue;
    }
    if (comments.length > 0) {
      lines.push(`${comments.length} review comment${comments.length === 1 ? '' : 's'} sent to you:`);
      // Notes on a quote (tk's annotator) read as Plannotator's numbered feedback; line comments stay a list.
      const plain = comments.filter((item) => item.comment!.annotation === undefined);
      const annotated = comments.filter((item) => item.comment!.annotation !== undefined);
      plain.forEach((item, index) => {
        const body = clip(item.comment!.body);
        lines.push(`${index + 1}) ${where(item.comment!)}${body ? ` — ${body}` : ''}`);
      });
      if (annotated.some((item) => isReplyPath(item.comment!.file))) lines.push('', "These notes are about your last reply (the quoted text is from it), not about the task's files.");
      for (const block of annotationBlocks(task, annotated)) lines.push('', block, '');
    }
    if (verdict?.kind === 'approved') {
      lines.push(`${task} is approved; the reviewer's \`tk close\` lands it — do not merge by hand.${comments.length > 0 ? ' Comments above are for the record; no new commit is needed unless they ask for one.' : ''}`);
    } else if (comments.length > 0 && comments.every((item) => isReplyPath(item.comment!.file ?? null))) {
      lines.push(`Answer or act on these notes in your next turn. \`${tk} comments ${task}\` lists them; resolve each one you addressed (\`${tk} comments resolve ${task} <cid>\`).`);
    } else {
      lines.push(`Run \`${tk} comments ${task}\`, fix in the task worktree, commit there, resolve each addressed comment (\`${tk} comments resolve ${task} <cid>\`), then \`${tk} finish ${task} --session ${session}\`.`);
    }
    sections.push(lines.join('\n'));
  }
  const head = answers.length === items.length ? '[tk answers — delivered to this session by the tk Claude Code plugin]' : '[tk review — delivered to this session by the tk Claude Code plugin]';
  return `${head}\n\n${sections.join('\n\n')}`;
};

/** Parses `tk deliveries --json`; null when the output is not that shape. */
export const parseDeliveries = (stdout: string): Delivery[] | null => {
  try {
    const value = JSON.parse(stdout) as { items?: unknown };
    if (!Array.isArray(value.items)) return null;
    return value.items.filter((item): item is Delivery =>
      typeof item === 'object' && item !== null && typeof (item as Delivery).seq === 'number' && typeof (item as Delivery).task === 'string'
      && typeof (item as Delivery).project?.path === 'string' && typeof (item as Delivery).project?.key === 'string');
  } catch {
    return null;
  }
};

/** Per project: its items and the last seq (what the ack and the claim name). */
export const projectBatches = (items: readonly Delivery[]): { readonly project: Delivery['project']; readonly items: Delivery[]; readonly lastSeq: number }[] => {
  const map = new Map<string, { project: Delivery['project']; items: Delivery[]; lastSeq: number }>();
  for (const item of items) {
    const entry = map.get(item.project.path) ?? { project: item.project, items: [], lastSeq: 0 };
    entry.items.push(item);
    entry.lastSeq = Math.max(entry.lastSeq, item.seq);
    map.set(item.project.path, entry);
  }
  return [...map.values()];
};

const safe = (text: string): string => text.replace(/[^A-Za-z0-9._-]/g, '_');

export class ReviewWake {
  #busy = false;
  #ticking = false;
  #held: Delivery[] = [];
  /** Acks owed after a submit whose ack failed: retried every tick. */
  #owedAcks: { path: string; seq: number; claim: string }[] = [];
  #disposed = false;
  /** The engine dropped our prompt (the person stopped the session): wait for their next turn. */
  #paused = false;

  constructor(private readonly host: Host, private readonly options: WakeOptions) {}

  get held(): readonly Delivery[] { return this.#held; }

  /** A main-loop turn started: hold anything found until it ends. */
  onTurnStart(): void { this.#busy = true; }

  /** A main-loop turn ended: the session is idle, deliver what waits. */
  onTurnComplete(): Promise<void> {
    this.#busy = false;
    this.#paused = false;
    return this.tick();
  }

  dispose(): void { this.#disposed = true; }

  /** One step: settle owed acks, poll while idle, deliver when idle. Never runs twice at once. */
  async tick(): Promise<void> {
    if (this.#ticking || this.#disposed) return;
    this.#ticking = true;
    try {
      await this.#settleAcks();
      if (this.#busy || this.#paused) return;
      if (this.#held.length === 0) {
        const found = await this.#fetch(this.options.waitSec);
        if (found === null || found.length === 0) return;
        this.#held = found;
      }
      if (!this.#busy && !this.#paused && !this.#disposed) await this.#deliver();
    } catch (error) {
      this.host.log(`tk review wake: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.#ticking = false;
    }
  }

  async #fetch(waitSec: number): Promise<Delivery[] | null> {
    const result = await this.host.run([...this.options.tk, 'deliveries', '--session', this.options.session, '--wait', String(waitSec), '--json'], { timeoutMs: (waitSec + 30) * 1000 });
    if (result.exitCode !== 0) {
      this.host.log(`tk review wake: tk deliveries exited ${result.exitCode}: ${result.stderr.trim().slice(0, 300)}`);
      return null;
    }
    const items = parseDeliveries(result.stdout);
    if (items === null) this.host.log('tk review wake: unreadable tk deliveries output');
    return items;
  }

  async #claim(name: string): Promise<boolean> {
    const parent = `${this.options.claimsDir}/${safe(this.options.session)}`;
    await this.host.run(['mkdir', '-p', parent]);
    return (await this.host.run(['mkdir', `${parent}/${safe(name)}`])).exitCode === 0;
  }

  async #release(name: string): Promise<void> {
    await this.host.run(['rmdir', `${this.options.claimsDir}/${safe(this.options.session)}/${safe(name)}`]);
  }

  async #ack(path: string, seq: number): Promise<boolean> {
    const result = await this.host.run([...this.options.tk, 'deliveries', 'ack', '--session', this.options.session, '--root', path, '--seq', String(seq), '--json'], { timeoutMs: 30_000 });
    if (result.exitCode !== 0) this.host.log(`tk review wake: ack of ${path} up to seq ${seq} failed (exit ${result.exitCode}): ${(result.stderr || result.stdout).trim().slice(0, 300)}; will retry`);
    return result.exitCode === 0;
  }

  async #settleAcks(): Promise<void> {
    const owed = this.#owedAcks;
    this.#owedAcks = [];
    for (const entry of owed) {
      if (await this.#ack(entry.path, entry.seq)) await this.#release(entry.claim);
      else this.#owedAcks.push(entry);
    }
  }

  async #deliver(): Promise<void> {
    // Read again: another process may have delivered, or more may have come.
    const fresh = await this.#fetch(0);
    if (fresh === null) return; // keep what is held; try again next tick
    this.#held = [];
    if (fresh.length === 0) return;
    const won: ReturnType<typeof projectBatches> = [];
    for (const batch of projectBatches(fresh)) {
      const name = `${batch.project.key}-${batch.lastSeq}`;
      if (await this.#claim(name)) {
        // Claims are dropped once acked, so a process that read before another's ack can win the claim late: confirm the batch is still pending.
        const again = await this.#fetch(0);
        if (again !== null && again.some((item) => item.project.path === batch.project.path && item.seq === batch.lastSeq)) won.push(batch);
        else await this.#release(name);
      } else this.host.log(`tk review wake: ${batch.project.key} up to seq ${batch.lastSeq} is being delivered by another process`);
    }
    if (won.length === 0) return;
    const items = won.flatMap((batch) => batch.items);
    const drop = await this.host.submit(formatPrompt(items, this.options.session, this.options.cwd)).catch((error: unknown) => (error instanceof Error ? error.message : String(error)) || 'submit failed');
    if (drop !== null) {
      for (const batch of won) await this.#release(`${batch.project.key}-${batch.lastSeq}`);
      this.#held = items;
      this.#paused = true;
      this.host.log(`tk review wake: prompt not taken (${drop}); will retry`);
      return;
    }
    // The claim only guards the window between submit and ack (after the ack the cursor is past the batch, so nobody re-reads it): drop it with the ack.
    for (const batch of won) {
      const claim = `${batch.project.key}-${batch.lastSeq}`;
      if (await this.#ack(batch.project.path, batch.lastSeq)) await this.#release(claim);
      else this.#owedAcks.push({ path: batch.project.path, seq: batch.lastSeq, claim });
    }
  }
}
