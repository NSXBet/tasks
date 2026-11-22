import { mergeFanoutLists, parseQuestionBlocks, recommendedLabels, type MessageQuestion, type OpenMessageRow, type TaskMessage, type TaskMessageCounts } from "@tasks/surface";
import { flag, stringFlag, type ParsedArgs } from "./args.js";
import { connectRootless, fanout } from "./all-projects.js";
import { bold, cyan, dim, green, output, yellow } from "./presentation.js";

/**
 * Task messages on the CLI: `tk ask` / `tk say` (the agent sends), `tk
 * messages` (the person lists, `-A` across projects through the daemon's
 * `message.inbox` fan-out) and `tk answer` (the person replies). Storage and
 * rules live in `@tasks/surface` (task-messages.ts); this file parses flags
 * and renders.
 */

/** The agent session a message is sent from: `--session`, then `TK_SESSION`, then Claude Code's `CLAUDE_CODE_SESSION_ID`. */
export function messageSession(args: ParsedArgs): string | undefined {
  const value = stringFlag(args, "session") || process.env["TK_SESSION"] || process.env["CLAUDE_CODE_SESSION_ID"];
  return value === undefined || value.trim() === "" ? undefined : value.trim();
}

const list = (args: ParsedArgs, name: string): readonly string[] => {
  const value = flag(args, name);
  return typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
};

/**
 * `--pick <key>=<choice>` (repeatable; several picks of one key add up on a
 * multi question) and `--text <key>=<text>`. Without `<key>=` the value goes
 * to the message's only question; with several questions the key is required.
 */
export function answersFromFlags(args: ParsedArgs, questions: readonly Pick<MessageQuestion, "key">[], fail: (message: string) => never): Record<string, string[] | string> {
  const answers: Record<string, string[] | string> = {};
  const split = (raw: string, name: string): { key: string; value: string } => {
    const match = /^(q\d+)=([\s\S]*)$/i.exec(raw);
    if (match !== null) return { key: match[1]!.toLowerCase(), value: match[2]! };
    if (questions.length === 1) return { key: questions[0]!.key, value: raw };
    return fail(`tk answer: --${name} needs <key>=<value> (keys: ${questions.map((question) => question.key).join(", ") || "none"})`);
  };
  for (const raw of list(args, "pick")) {
    const { key, value } = split(raw, "pick");
    const prior = answers[key];
    if (typeof prior === "string") fail(`tk answer: ${key} has both --pick and --text`);
    answers[key] = [...(prior ?? []), value];
  }
  for (const raw of list(args, "text")) {
    const { key, value } = split(raw, "text");
    if (answers[key] !== undefined) fail(`tk answer: ${key} is answered twice`);
    answers[key] = value;
  }
  return answers;
}

/** `tk ask` refuses a body with no question block (that is `tk say`). */
export function requireQuestions(body: string, fail: (message: string) => never): void {
  if (parseQuestionBlocks(body).length === 0) fail("tk ask: the body has no :::question block (see `tk help ask`); send a plain message with tk say");
}

const firstLine = (text: string): string => (text.split(/\r?\n/).find((line) => line.trim() !== "" && !line.trim().startsWith(":::")) ?? "").trim();

function formatQuestion(question: MessageQuestion, answer: readonly string[] | string | undefined): string[] {
  const flags = [question.stopped !== undefined ? yellow(`stopped: ${question.stopped}`) : null, question.holdsUp !== undefined ? dim(`holds up: ${question.holdsUp}`) : null].filter((part) => part !== null);
  const lines = [`  ${bold(question.key)} ${question.prompt}${question.kind === "multi" ? dim(" (any number)") : question.kind === "text" ? dim(" (free text)") : ""}${flags.length > 0 ? `  ${flags.join("  ")}` : ""}`];
  if (question.context !== undefined) for (const line of question.context.split(/\r?\n/)) lines.push(`     ${dim(line)}`);
  const recommended = new Set(recommendedLabels(question));
  (question.choices ?? []).forEach((choice, index) => {
    const picked = Array.isArray(answer) && answer.includes(choice.label);
    lines.push(`     ${picked ? green("●") : "○"} ${index + 1}) ${choice.label}${choice.description !== undefined ? dim(` — ${choice.description}`) : ""}${recommended.has(choice.label) ? cyan(" (recommended)") : ""}`);
  });
  if (question.recommended !== undefined && recommended.size === 0) lines.push(`     ${dim(`Recommended: ${question.recommended}`)}`);
  if (typeof answer === "string") lines.push(`     ${green("→")} ${question.kind === "text" ? answer : `Other: ${answer}`}`);
  return lines;
}

/** One message in full: header, body, questions with the latest answer, replies. */
export function formatMessage(message: TaskMessage, label = message.task): string {
  const state = message.state === "open" ? yellow("open") : message.state === "answered" ? green("answered") : dim("closed");
  const lines = [`${cyan(label)} ${dim(message.thread)} ${state} ${dim(`· ${message.from} ${message.author}${message.session !== null ? ` · session ${message.session}` : ""} · ${message.at}`)}`];
  const prose = message.body.split(/\r?\n/);
  let inBlock = false;
  for (const line of prose) {
    if (/^\s*:::question/.test(line)) { inBlock = true; continue; }
    if (inBlock) { if (/^\s*:::\s*$/.test(line)) inBlock = false; continue; }
    if (line.trim() !== "") lines.push(`  ${line}`);
  }
  for (const attachment of message.attachments) lines.push(`  ${dim(`attachment ${attachment.path}${attachment.evidence !== undefined ? ` (evidence:${attachment.evidence})` : ""}`)}`);
  const latest: Record<string, readonly string[] | string> = {};
  for (const reply of message.replies) Object.assign(latest, reply.answers ?? {});
  for (const question of message.questions) lines.push(...formatQuestion(question, latest[question.key]));
  for (const reply of message.replies) if (reply.note !== undefined) lines.push(`  ${green("note")} ${dim(`(${reply.author})`)} ${reply.note}`);
  return lines.join("\n");
}

export function formatMessageList(id: string, result: { readonly messages: readonly TaskMessage[]; readonly counts: TaskMessageCounts }): string {
  if (result.messages.length === 0) return dim(`No messages on ${id}`);
  const head = bold(`${result.counts.total} message${result.counts.total === 1 ? "" : "s"} on ${id} · ${result.counts.open} open · ${result.counts.answered} answered`);
  return [head, ...result.messages.map((message) => formatMessage(message))].join("\n\n");
}

/** The Inbox: open messages (one line each plus their questions), newest first. */
export function formatInbox(rows: readonly (OpenMessageRow & { readonly qualifiedId?: string })[], scope: string): string {
  if (rows.length === 0) return dim(`No open questions ${scope}`);
  const head = bold(`${rows.length} open message${rows.length === 1 ? "" : "s"} ${scope}`);
  const blocks = rows.map((row) => {
    const label = row.qualifiedId ?? row.id;
    const lines = [`${cyan(label)} ${dim(row.thread)} ${row.title} ${dim(`· ${row.author} · ${row.at}`)}`];
    const lead = firstLine(row.body);
    if (lead !== "" && !(row.questions.length > 0 && lead === row.questions[0]!.prompt)) lines.push(`  ${lead}`);
    for (const question of row.questions.filter((entry) => row.unanswered.includes(entry.key))) lines.push(...formatQuestion(question, undefined));
    lines.push(`  ${dim(`answer: tk answer ${label} ${row.thread} ${row.questions.length > 0 ? `--pick ${row.questions[0]!.key}=<choice|n> ` : ""}--note "…"`)}`);
    return lines.join("\n");
  });
  return [head, ...blocks].join("\n\n");
}

/** `tk messages -A`: `message.inbox` fanned out by the daemon, merged with `mergeFanoutLists`. */
export async function runMessagesAllProjects(deps: { readonly start: string; readonly json: boolean; readonly all: boolean; readonly fail: (message: string) => never }): Promise<void> {
  const client = await connectRootless(deps.start).catch((error: unknown) => deps.fail(`tk messages --all-projects: ${error instanceof Error ? error.message : String(error)}`));
  let merged;
  try { merged = mergeFanoutLists(await fanout<readonly OpenMessageRow[]>(client, "message.inbox", deps.all ? { all: true } : {})); } finally { client.close(); }
  if (merged.skipped.length > 0) {
    const names = merged.skipped.map((s) => `${s.key} (${s.error.message})`).join("; ");
    process.stderr.write(`${dim(`warning: skipped ${merged.skipped.length} project${merged.skipped.length === 1 ? "" : "s"}: ${names}`)}\n`);
  }
  if (deps.json) output({ items: merged.items, skipped: merged.skipped }, true);
  else console.log(formatInbox(merged.items, "across projects"));
}
