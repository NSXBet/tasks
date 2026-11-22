import { HARNESS_REGISTRY } from '@tasks/domain';
import { reviewOps } from '@tasks/review/data';
import { Type, type Static, type TSchema } from 'typebox';
import { ackAgentDeliveries, addressToAgent, listWorkspaces, pendingAgentDeliveries, type FanoutEntry as SurfaceFanoutEntry, type FanoutEnvelope, type FanoutSkipped, type SprintStartOutcome, type TasksSurface } from '@tasks/surface';
import { PROTOCOL_VERSION, VERBS_VERSION, type HelloResult, type RpcWireError } from './protocol.js';

/**
 * The single verb table: every RPC method tk serves, one entry each. The CLI,
 * web routes, and the tkd daemon all dispatch through this table — a method is
 * addable in exactly one place.
 *
 * Handlers return surface Results verbatim (`{ok:true,value}` /
 * `{ok:false,error:{kind,message}}`) — the wire shape already matches. Only
 * composed handlers (hello, board.get) build their own value.
 *
 * Deliberately excluded from RPC v1 (documented here so the table stays the
 * single source of truth):
 * - `surface.evidenceRead` — binary bytes; transports serve it as a blob
 *   route (e.g. web's `/api/issue/:id/blob/:ref`), not a JSON frame.
 * - `surface.watch` — server-push events; arrives as the events channel
 *   (slice 4), not a request/response verb.
 */

export type RpcOutcome<T = unknown> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: RpcWireError };

/** Per-call context injected by the transport (who is acting, clock). */
export interface RpcContext {
  readonly actor: string;
}

export interface RpcVerb<P = any, R = unknown> {
  /** One-line, model-facing description: what the verb does, key params, what it returns. Metadata only — not part of the wire contract. */
  readonly description: string;
  /** Typebox schema for `params`; undefined = no params ({} accepted). */
  readonly params: TSchema | undefined;
  /** Validates-and-cast params in dispatch; handler receives checked params. */
  readonly handler: (surface: TasksSurface, params: P, ctx: RpcContext) => Promise<RpcOutcome<R>>;
  /**
   * Read verb that, called without `root` on a transport that can enumerate
   * workspaces (the daemon), runs against every registered workspace and returns a
   * {@link FanoutResult}. Accepts an optional `workspaces` key filter; with `root` it
   * behaves as a plain single-workspace call.
   */
  readonly fanout?: true;
  /** Needs no workspace: dispatched without a root, the handler receives no surface (hello, workspaces.list). */
  readonly machine?: true;
}

/**
 * The fan-out envelope types are defined once, in `@tasks/surface` (which cannot
 * depend on this package); the wire names are aliases of them.
 *
 * - {@link FanoutEntry}: one workspace's slice, the verb's normal value tagged with the workspace.
 * - {@link FanoutSkip}: a workspace a fan-out call could not read: skipped, never fatal.
 * - {@link FanoutResult}: value of a rootless call to a `fanout` verb; `workspaces` is ordered like
 *   the registry (most recently seen first).
 */
export type FanoutEntry<T = unknown> = SurfaceFanoutEntry<T>;
export type FanoutSkip = FanoutSkipped;
export type FanoutResult<T = unknown> = FanoutEnvelope<T>;

const str = () => Type.String();
const optStr = () => Type.Optional(Type.String());
const optNullOrStr = () => Type.Optional(Type.Union([Type.String(), Type.Null()]));
const id = str();
const metadata = () => Type.Record(Type.String(), Type.Unknown());
/** `issue.attachEvidence` content: utf8 text as-is, or base64 for binary payloads. */
const decodeContent = (content: string, encoding: 'utf8' | 'base64' | undefined): Uint8Array =>
  encoding === 'base64' ? new Uint8Array(Buffer.from(content, 'base64')) : new TextEncoder().encode(content);

/** Optional registry-key filter accepted by every `fanout` verb (ignored when `root` is given). */
const workspacesFilter = () => Type.Optional(Type.Array(Type.String()));
const FanoutParams = Type.Object({ workspaces: workspacesFilter() });

const ListOptionsSchema = Type.Object({
  workspaces: workspacesFilter(),
  status: optStr(),
  parent: optStr(),
  assignee: optStr(),
  type: optStr(),
  priority: Type.Optional(Type.Number()),
  label: optStr(),
  sprint: optStr(),
  archived: Type.Optional(Type.Boolean()),
  limit: Type.Optional(Type.Number()),
  claim: Type.Optional(Type.Boolean()),
});

const CreateParams = Type.Object({
  title: str(),
  description: optStr(),
  status: optStr(),
  priority: Type.Optional(Type.Number()),
  type: optStr(),
  owner: optNullOrStr(),
  assignee: optNullOrStr(),
  due: optNullOrStr(),
  deferUntil: optNullOrStr(),
  parent: optStr(),
  labels: Type.Optional(Type.Array(str())),
  notes: optNullOrStr(),
  design: optNullOrStr(),
  acceptanceCriteria: optNullOrStr(),
  estimate: Type.Optional(Type.Union([Type.Number(), Type.Null()])),
  specId: optNullOrStr(),
  externalRef: optNullOrStr(),
  branch: optNullOrStr(),
  metadata: Type.Optional(metadata()),
  attachments: Type.Optional(Type.Array(Type.Object({ path: str(), metadata: Type.Optional(metadata()) }))),
  deps: Type.Optional(Type.Array(str())),
});

const UpdateParams = Type.Object({
  id,
  title: optStr(),
  description: optNullOrStr(),
  status: optStr(),
  priority: Type.Optional(Type.Number()),
  type: optStr(),
  owner: optNullOrStr(),
  assignee: optNullOrStr(),
  due: optNullOrStr(),
  deferUntil: optNullOrStr(),
  parent: optNullOrStr(),
  labels: Type.Optional(Type.Array(str())),
  notes: optNullOrStr(),
  design: optNullOrStr(),
  acceptanceCriteria: optNullOrStr(),
  estimate: Type.Optional(Type.Union([Type.Number(), Type.Null()])),
  specId: optNullOrStr(),
  externalRef: optNullOrStr(),
  branch: optNullOrStr(),
  metadata: Type.Optional(metadata()),
});

/**
 * Verb constructors. They carry the typebox schema's static type (`params`) and the
 * handler's value type (`result`) into the entry's type, so `typeof VERBS` is the
 * per-verb contract clients derive from (see {@link VerbContract}).
 */
/* The handler sees `params: any`: dispatch has already validated them against `S`, and the surface's own (stricter, exactOptional) input types are not the wire's. */
const verb = <S extends TSchema, R>(description: string, params: S, handler: (surface: TasksSurface, params: any, ctx: RpcContext) => Promise<RpcOutcome<R>>): RpcVerb<Static<S>, R> => ({ description, params, handler });
const noParams = <R>(description: string, handler: (surface: TasksSurface, params: Record<string, never>, ctx: RpcContext) => Promise<RpcOutcome<R>>, machine = false): RpcVerb<Record<string, never>, R> => ({ description, params: undefined, handler, ...(machine ? { machine: true as const } : {}) });
const FANOUT_NOTE = ' Without root (daemon): runs on every registered workspace; accepts workspaces (key filter) and returns { workspaces: [{ key, path, value }], skipped: [{ key, path, error }] }.';
/** Marks a read verb as fanning out across registered workspaces when called without root; its params schema must include `workspaces`. */
const fanout = <P, R>(v: RpcVerb<P, R>): RpcVerb<P, R> & { readonly fanout: true } => ({ ...v, description: v.description + FANOUT_NOTE, fanout: true });

const LeaseAcquireParams = Type.Object({
  name: str(),
  holder: str(),
  purpose: optStr(),
  ttlMs: Type.Optional(Type.Number()),
  waitMs: Type.Optional(Type.Number()),
  issue: optNullOrStr(),
});

const LeaseReleaseParams = Type.Object({ name: str(), holder: str() });

const LeaseRenewParams = Type.Object({
  name: str(),
  holder: str(),
  ttlMs: Type.Optional(Type.Number()),
});

const VERBS = {
  hello: noParams('Handshake: returns the tk identity, protocol and verbs versions, and the sorted list of served method names.', async (): Promise<RpcOutcome<HelloResult>> => ({
    ok: true,
    value: { tk: 'tk', protocol: PROTOCOL_VERSION, verbs: VERBS_VERSION, methods: Object.keys(VERB_TABLE).sort() },
  }), true),

  'board.get': fanout(verb('Get the whole board in one call: all issues, the acting user, the current time, all sprints, the active sprint (or null), and the agent harness registry (harnesses).', FanoutParams, async (surface, _params, ctx) => {
    const page = await surface.all();
    if (!page.ok) return page;
    const sprints = await surface.sprintList();
    const list = sprints.ok ? sprints.value : [];
    return {
      ok: true,
      value: {
        issues: page.value,
        actor: ctx.actor,
        now: new Date().toISOString(),
        sprints: list,
        activeSprint: list.find((sprint) => sprint.status === 'active') ?? null,
        harnesses: HARNESS_REGISTRY,
      },
    };
  })),

  'issue.create': verb('Create an issue. Requires title; optional description, status, priority, type, assignee, parent, labels, deps, and more. Returns the created issue.', CreateParams, (surface, p) => surface.create(p)),
  'issue.show': verb('Show one issue by id with its full detail (fields, dependencies, comments). Returns the issue.', Type.Object({ id }), (surface, p) => surface.show(p.id)),
  'issue.syncReport': verb('Report how a task branch stands against its base branch: ahead/behind counts, predicted rebase conflict (with files), and whether a sync rebase is in progress. Read-only; never touches a working tree. Requires id. Returns the report.', Type.Object({ id }), (surface, p) => surface.syncReport(p.id)),
  'issue.list': fanout(verb('List issues, optionally filtered by status, parent, assignee, type, priority, label, sprint, or archived; supports limit. Returns an array of issues.', ListOptionsSchema, (surface, p) => surface.list(p))),
  'issue.ready': fanout(verb('List issues that are ready to work on (open, unblocked); accepts the same filters as issue.list. Returns an array of issues.', ListOptionsSchema, (surface, p) => surface.ready(p))),
  'issue.blocked': fanout(verb('List issues that are blocked by unresolved dependencies. Returns an array of issues.', FanoutParams, (surface) => surface.blocked())),
  'issue.search': fanout(verb('Full-text search issues by text. Returns matching issues.', Type.Object({ workspaces: workspacesFilter(), text: str() }), (surface, p) => surface.search(p.text))),
  'issue.query': fanout(verb('Query issues with a filter expression string. Returns matching issues.', Type.Object({ workspaces: workspacesFilter(), expression: str() }), (surface, p) => surface.query(p.expression))),
  'issue.stale': fanout(verb('List issues not updated in the given number of days. Returns an array of issues.', Type.Object({ workspaces: workspacesFilter(), days: Type.Number() }), (surface, p) => surface.stale(p.days))),
  'issue.orphans': fanout(verb('List issues with no parent epic and no dependencies. Returns an array of issues.', FanoutParams, (surface) => surface.orphans())),
  'issue.children': verb('List the direct child issues of an issue by id. Returns an array of issues.', Type.Object({ id }), (surface, p) => surface.children(p.id)),
  'issue.epic': verb('Show an epic by id with its children and progress. Returns the epic summary.', Type.Object({ id }), (surface, p) => surface.epic(p.id)),
  'issue.update': verb('Update fields of an issue by id (title, description, status, priority, type, assignee, parent, labels, notes, and more). Only supplied fields change. Returns the updated issue.', UpdateParams, (surface, { id: issueId, ...patch }) => surface.update(issueId, patch)),
  'issue.status': verb('Set an issue status by id, with an optional reason. Returns the updated issue.', Type.Object({ id, status: str(), reason: Type.Optional(str()), noMerge: Type.Optional(Type.Boolean()), force: Type.Optional(Type.Boolean()), strategy: Type.Optional(Type.Union([Type.Literal('rebase'), Type.Literal('merge'), Type.Literal('squash')])) }), (surface, p) => surface.status(p.id, { status: p.status, reason: p.reason, ...(p.noMerge === undefined ? {} : { noMerge: p.noMerge }), ...(p.force === undefined ? {} : { force: p.force }), ...(p.strategy === undefined ? {} : { strategy: p.strategy }) })),
  'issue.finish': verb('Hand an issue over for review: stamps the session id and moves it to ready-to-review. Requires id and session. Returns the updated issue.', Type.Object({ id, session: str() }), (surface, p) => surface.finish(p.id, p.session)),
  'issue.defer': verb('Defer an issue by id, optionally until a date. Returns the updated issue.', Type.Object({ id, until: Type.Optional(str()) }), (surface, p) => surface.defer(p.id, p.until)),
  'issue.undefer': verb('Clear the deferral of an issue by id. Returns the updated issue.', Type.Object({ id }), (surface, p) => surface.undefer(p.id)),
  'issue.archive': verb('Archive an issue by id. Returns the updated issue.', Type.Object({ id }), (surface, p) => surface.archive(p.id)),
  'issue.unarchive': verb('Restore an archived issue by id. Returns the updated issue.', Type.Object({ id }), (surface, p) => surface.unarchive(p.id)),
  'issue.claim': verb('Claim an issue by id for the acting user and mark it in progress. Returns the updated issue.', Type.Object({ id }), (surface, p) => surface.claim(p.id)),
  'issue.assign': verb('Assign an issue by id to the given assignee. Returns the updated issue.', Type.Object({ id, assignee: str() }), (surface, p) => surface.assign(p.id, p.assignee)),
  'issue.priority': verb('Set the numeric priority of an issue by id. Returns the updated issue.', Type.Object({ id, priority: Type.Number() }), (surface, p) => surface.priority(p.id, p.priority)),
  'issue.labelAdd': verb('Add a label to an issue by id. Returns the updated issue.', Type.Object({ id, label: str() }), (surface, p) => surface.labelAdd(p.id, p.label)),
  'issue.labelRemove': verb('Remove a label from an issue by id. Returns the updated issue.', Type.Object({ id, label: str() }), (surface, p) => surface.labelRemove(p.id, p.label)),
  'issue.note': verb('Append a progress note (body) to an issue by id. Returns the updated issue.', Type.Object({ id, body: str() }), (surface, p) => surface.note(p.id, p.body)),
  'issue.duplicate': verb('Mark an issue as a duplicate of a canonical issue and close it. Requires id and canonical.', Type.Object({ id, canonical: str() }), (surface, p) => surface.duplicate(p.id, p.canonical)),
  'issue.supersede': verb('Mark an issue as superseded by a replacement issue and close it. Requires id and replacement.', Type.Object({ id, replacement: str() }), (surface, p) => surface.supersede(p.id, p.replacement)),
  'issue.closeMany': verb('Close several issues by ids with an optional shared reason. Returns the closed issues.', Type.Object({ ids: Type.Array(str()), reason: Type.Optional(str()) }), (surface, p) => surface.closeMany(p.ids, p.reason)),
  'issue.rename': verb('Rename an issue id from one id to another (from, to). Returns the renamed issue.', Type.Object({ from: str(), to: str() }), (surface, p) => surface.rename(p.from, p.to)),
  'issue.delete': verb('Permanently delete issues by ids. Returns the deleted ids.', Type.Object({ ids: Type.Array(str()) }), (surface, p) => surface.delete(p.ids)),
  'issue.attach': verb('Attach a file path reference (with optional metadata) to an issue; the bytes are not copied (issue.attachEvidence stores content). Returns the updated issue.', Type.Object({ id, path: str(), metadata: Type.Optional(metadata()) }), (surface, p) => surface.attach(p.id, p.path, p.metadata)),
  'issue.attachEvidence': verb('Attach content as an evidence blob on an issue, without a file on disk. Requires id, name (a bare file name: the display name, mime source, and slug identity — the same name replaces that evidence in place) and content; encoding is utf8 (default) or base64 for binary. Optional kind tags what the evidence shows: mock, before or after (any other value is rejected; omitted keeps the kind a replaced evidence already had). Returns the updated issue.', Type.Object({ id, name: str(), content: str(), encoding: Type.Optional(Type.Union([Type.Literal('utf8'), Type.Literal('base64')])), kind: optStr() }), (surface, p) => surface.attachEvidence(p.id, { name: p.name, bytes: decodeContent(p.content, p.encoding) }, { kind: p.kind })),
  'issue.detach': verb('Detach a file from an issue by its path. Returns the updated issue.', Type.Object({ id, path: str() }), (surface, p) => surface.detach(p.id, p.path)),
  'issue.detachBlob': verb('Detach an attachment from an issue by its blob ref. Returns the updated issue.', Type.Object({ id, ref: str() }), (surface, p) => surface.detachBlob(p.id, p.ref)),
  'issue.comments': verb('List the comments on an issue by id. Returns an array of comments.', Type.Object({ id }), (surface, p) => surface.comments(p.id)),
  'issue.comment': verb('Add a comment (body) to an issue by id. With toAgent, the comment is addressed to the agent that finished the task (the body is prefixed with @agent) and the Claude Code plugin delivers it to that session as its next prompt. Returns the new comment.', Type.Object({ id, body: str(), toAgent: Type.Optional(Type.Boolean()) }), (surface, p) => surface.comment(p.id, p.toAgent === true ? addressToAgent(p.body) : p.body)),

  'comments.list': verb('List the review comments on an issue by id. Returns an array of review comments.', Type.Object({ id }), (surface, p) => surface.reviewComments(p.id)),
  'comments.send': verb('Send review comments on an issue (all, or only the given comment ids) back to the agent. Returns the sent comments.', Type.Object({ id, ids: Type.Optional(Type.Array(str())) }), (surface, p) => surface.reviewCommentsSend(p.id, p.ids)),
  'comments.status': verb('Set the status of a review comment (for example resolved) on an issue. Requires id, comment, and status.', Type.Object({ id, comment: str(), status: str() }), (surface, p) => surface.reviewCommentStatus(p.id, p.comment, p.status)),

  'message.send': verb('Send the person a message on a task from an agent session: markdown body; :::question / :::question-multi / :::question-text blocks become questions (choices "- [ ] label — why", Recommended:, Stopped:, Holds up:). Requires id and body; session (the agent session the answer goes back to) and attachments (file paths, stored as evidence) optional. Returns the message { task, thread, from, author, session, at, body, attachments, questions, replies, state, unanswered }.', Type.Object({ id, body: str(), session: optStr(), attachments: Type.Optional(Type.Array(str())) }), (surface, p) => surface.messageSend(p.id, { body: p.body, session: p.session, attachments: p.attachments })),
  'message.list': verb('List the messages on a task, oldest first, each with its questions, replies and state (open | answered | closed). Requires id. Returns { messages, counts: { total, open, answered, openQuestions } }.', Type.Object({ id }), (surface, p) => surface.messageList(p.id)),
  'message.answer': verb('Answer a message on a task in one reply: answers maps a question key (q1, q2, …) to picked choices (array: label, 1-based number or unique prefix) or free text (string; "Other" on a choice question), plus an optional note; at least one of them. The reply is delivered to the session that sent the message (agent.deliveries kind answer). Requires id and thread. Returns the message.', Type.Object({ id, thread: str(), answers: Type.Optional(Type.Record(Type.String(), Type.Union([Type.Array(Type.String()), Type.String()]))), note: optStr() }), (surface, p) => surface.messageAnswer(p.id, p.thread, { answers: p.answers, note: p.note })),
  'message.inbox': fanout(verb('List open agent messages that still ask something (all: plain open messages too; answered: answered messages too, updatedAt = the last reply), newest first: the Inbox rows, each a message plus id (the task id), title, status and updatedAt. Returns an array.', Type.Object({ workspaces: workspacesFilter(), all: Type.Optional(Type.Boolean()), answered: Type.Optional(Type.Boolean()) }), (surface, p) => surface.messageInbox({ all: p.all, answered: p.answered }))),

  'review.get': verb('Live review payload of a task: branch, worktree, base, head, commits, files, counts, the working-tree patch (null when nothing to diff), and the blob evidence. Requires id. Returns the payload.', Type.Object({ id }), (surface, p) => reviewOps(surface).get(p.id)),
  'review.taskview': verb('The task page model in one call: per-file stats, changes tree, minimap, artifact groups, evidence, sessions, workspace facts (branch, worktree, dirty count, PR), and a comments preview. Requires id.', Type.Object({ id }), (surface, p) => reviewOps(surface).taskview(p.id)),
  'review.file.read': verb('Read a file from the task worktree (path is repo-relative; escapes are refused). side "base" reads it at the pinned changeset base instead (missing when added on the branch). render "doc" on a markdown path also returns sanitized per-block HTML (blocks). Returns { contents, blocks? }.', Type.Object({ id, path: str(), side: optStr(), render: optStr() }), (surface, p) => reviewOps(surface).fileRead(p.id, { path: p.path, side: p.side ?? null, render: p.render ?? null })),
  'review.file.write': verb('Write a file inside the task worktree (refused with no_worktree when the task has none; paths that escape it are refused). Requires id, path, and contents. Returns {}.', Type.Object({ id, path: str(), contents: str() }), (surface, p) => reviewOps(surface).fileWrite(p.id, { path: p.path, contents: p.contents })),
  'review.thread.list': verb('List the review threads of a task: the thread list with each thread\'s location, status, comments, and the counts. Requires id.', Type.Object({ id }), (surface, p) => reviewOps(surface).threadList(p.id)),
  'review.thread.create': verb('Open a review thread on a task. Requires id and body, and a filePath or an evidenceId; line (and endLine past it) and side (old | new) anchor it. An evidenceId anchors it at evidence:<id>. An optional anchor (the annotator\'s quote anchor: kind comment | looks_good | delete, quote, prefix, suffix, source { start, end, version } in UTF-8 bytes, block, scope file | change for a note on a whole file or the whole change, which has no quote) makes it a note on a quote; it is re-found by its quote when the document changes. A note on diff lines sends side and a line range with it. Returns the thread.', Type.Object({ id, body: str(), filePath: optStr(), evidenceId: optStr(), line: Type.Optional(Type.Number()), endLine: Type.Optional(Type.Number()), side: optStr(), anchor: Type.Optional(Type.Record(Type.String(), Type.Unknown())) }), (surface, { id: issueId, ...input }) => reviewOps(surface).threadCreate(issueId, input)),
  'review.thread.reply': verb('Reply on a review thread. Requires id, thread, and body. Returns the thread.', Type.Object({ id, thread: str(), body: str() }), (surface, p) => reviewOps(surface).threadReply(p.id, p.thread, p.body)),
  'review.thread.editComment': verb('Edit a comment of a review thread (sets editedAt). Requires id, thread, comment, and body. Returns the thread.', Type.Object({ id, thread: str(), comment: str(), body: str() }), (surface, p) => reviewOps(surface).threadEditComment(p.id, p.thread, p.comment, p.body)),
  'review.thread.setStatus': verb('Set the status of a review thread to open, resolved, or dismissed; sent is never a target (review.send moves open comments to sent). Requires id, thread, and status. Returns the thread.', Type.Object({ id, thread: str(), status: Type.Union([Type.Literal('open'), Type.Literal('resolved'), Type.Literal('dismissed')]) }), (surface, p) => reviewOps(surface).threadSetStatus(p.id, p.thread, p.status)),
  'review.send': verb('Send the open review threads of a task (or only the given thread ids) to the agent: open becomes sent. Requires id. Returns { sent: cards, counts }.', Type.Object({ id, ids: Type.Optional(Type.Array(str())) }), (surface, p) => reviewOps(surface).send(p.id, p.ids)),

  'workspace.commit': verb('Commit all tracked changes (git commit --all; never untracked files, never pushed) in the task worktree. Requires id and message. Returns { sha, report }.', Type.Object({ id, message: str() }), (surface, p) => reviewOps(surface).commit(p.id, p.message)),
  'workspace.pr': verb('Open or refresh the pull request of a task (the tk pr create path). Requires id. Returns { op, pr }.', Type.Object({ id }), (surface, p) => reviewOps(surface).pr(p.id)),

  'deps.list': verb('List the dependencies of an issue by id; direction up or down. Returns an array of dependency edges.', Type.Object({ id, direction: Type.Optional(Type.Union([Type.Literal('up'), Type.Literal('down')])) }), (surface, p) => surface.depList(p.id, p.direction)),
  'deps.add': verb('Add a dependency from an issue (id) on a target issue, with an optional dependency type. Returns the edge.', Type.Object({ id, target: str(), type: Type.Optional(str()) }), (surface, p) => surface.depAdd(p.id, p.target, p.type)),
  'deps.remove': verb('Remove the dependency from an issue (id) on a target issue, with an optional dependency type.', Type.Object({ id, target: str(), type: Type.Optional(str()) }), (surface, p) => surface.depRemove(p.id, p.target, p.type)),
  'deps.link': verb('Link two issues (id1, id2) with an optional relation type. Returns the link.', Type.Object({ id1: str(), id2: str(), type: Type.Optional(str()) }), (surface, p) => surface.link(p.id1, p.id2, p.type)),

  'sprint.list': noParams('List all sprints. Returns an array of sprints.', (surface) => surface.sprintList()),
  'sprint.start': verb('Start a new sprint by name; optionally carry over unfinished issues. Returns the sprint.', Type.Object({ name: str(), carry: Type.Optional(Type.Boolean()) }), (surface, p): Promise<RpcOutcome<SprintStartOutcome>> => surface.sprintStart(p.name, { carry: p.carry })),
  'sprint.close': noParams('Close the active sprint. Returns the closed sprint.', (surface) => surface.sprintClose()),
  'sprint.add': verb('Add an issue by id to the active sprint. Returns the updated issue.', Type.Object({ id }), (surface, p) => surface.sprintAdd(p.id)),
  'sprint.remove': verb('Remove an issue by id from its sprint. Returns the updated issue.', Type.Object({ id }), (surface, p) => surface.sprintRemove(p.id)),
  'sprint.move': verb('Move an issue by id to a target sprint. Returns the updated issue.', Type.Object({ id, target: str() }), (surface, p) => surface.sprintMove(p.id, p.target)),

  'views.all': fanout(verb('List every issue on the board. Returns an array of issues.', FanoutParams, (surface) => surface.all())),
  'views.counts': fanout(verb('Count issues grouped by status. Returns the counts.', FanoutParams, (surface) => surface.counts())),
  'views.stats': fanout(verb('Compute board statistics (totals, breakdowns by status, type, priority). Returns the stats.', FanoutParams, (surface) => surface.stats())),
  'views.tree': fanout(verb('Render the issue hierarchy as a tree; optional all, status filter, and depth. Returns the tree.', Type.Object({ workspaces: workspacesFilter(), all: Type.Optional(Type.Boolean()), status: optStr(), depth: Type.Optional(Type.Number()) }), (surface, p) => surface.tree({ all: p.all, status: p.status, depth: p.depth }))),
  'views.graph': fanout(verb('Return the dependency graph of all issues (nodes and edges).', FanoutParams, (surface) => surface.graph())),
  'views.duplicates': fanout(verb('Find likely duplicate issues; optional minSimilarity threshold. Returns groups of similar issues.', Type.Object({ workspaces: workspacesFilter(), minSimilarity: Type.Optional(Type.Number()) }), (surface, p) => surface.duplicates(p.minSimilarity))),
  'views.lint': fanout(verb('Lint issues for missing or inconsistent fields; optionally restrict by ids, type, or status. Returns the findings.', Type.Object({ workspaces: workspacesFilter(), ids: Type.Optional(Type.Array(str())), type: optStr(), status: optStr() }), (surface, p) => surface.lint({ ids: p.ids, type: p.type, status: p.status }))),

  'agent.deliveries': fanout(verb('List the deliveries not yet delivered to an agent session (session = the id `tk finish --session` or `message.send` recorded): review comments sent to the agent, notes, approvals and rejections on tasks that session finished, and answers to the messages it sent, oldest first. Returns { session, cursor, items: [{ seq, task, kind: comment|approved|rejected|note|answer, at, actor, comment?, answer? }] }; ack the last seq with agent.ack once delivered.', Type.Object({ workspaces: workspacesFilter(), session: str() }), async (_surface, p) => ({ ok: true as const, value: await pendingAgentDeliveries(_surface.store.tasksDir, p.session) }))),
  'agent.ack': verb('Mark review deliveries up to seq as delivered to an agent session in this workspace, so agent.deliveries never lists them again. The cursor never moves back. Returns { session, cursor }.', Type.Object({ session: str(), seq: Type.Integer({ minimum: 0 }) }), async (surface, p) => ({ ok: true as const, value: await ackAgentDeliveries(surface.store.tasksDir, p.session, p.seq) })),

  'runtime.list': noParams('List the running agent runtimes (sessions) known to tk. Returns an array of runs.', (surface) => surface.runtimeList().then((value) => ({ ok: true as const, value }))),
  'runtime.activity': verb('List recent runtime activity; optional limit. Returns an array of activity entries.', Type.Object({ limit: Type.Optional(Type.Number()) }), (surface, p) => surface.runtimeActivity({ limit: p.limit }).then((value) => ({ ok: true as const, value }))),
  'inbox.list': verb('List inbox entries from agent runs; optionally include already archived ones (all). Returns an array of entries.', Type.Object({ all: Type.Optional(Type.Boolean()) }), (surface, p) => surface.inbox({ all: p.all }).then((value) => ({ ok: true as const, value }))),
  'inbox.read': verb('Read one inbox entry by runId. Returns the entry.', Type.Object({ runId: str() }), (surface, p) => surface.inboxRead(p.runId).then((value) => ({ ok: true as const, value }))),
  'inbox.archive': verb('Archive an inbox entry by runId.', Type.Object({ runId: str() }), (surface, p) => surface.inboxArchive(p.runId).then((value) => ({ ok: true as const, value }))),

  'workspaces.list': noParams('List the machine-level registry of tk workspaces, most recently seen first. Returns { workspaces: [{ key, path, lastSeen }] }. Needs no root.', async (): Promise<RpcOutcome<{ readonly workspaces: Awaited<ReturnType<typeof listWorkspaces>> }>> => ({ ok: true, value: { workspaces: await listWorkspaces() } }), true),

  'lease.acquire': verb('Acquire a named lease for a holder, optionally with purpose, ttlMs, waitMs, and issue. Returns the lease.', LeaseAcquireParams, (surface, p) => surface.leaseAcquire(p)),
  'lease.list': noParams('List the active leases. Returns an array of leases.', (surface) => surface.leaseList()),
  'lease.release': verb('Release a named lease held by holder.', LeaseReleaseParams, (surface, p) => surface.leaseRelease(p)),
  'lease.renew': verb('Renew a named lease held by holder, optionally with a new ttlMs. Returns the lease.', LeaseRenewParams, (surface, p) => surface.leaseRenew(p)),
} satisfies Record<string, RpcVerb>;

/** Runtime view of the table: string-indexed, for the dispatcher and listings. */
export const VERB_TABLE: Readonly<Record<string, RpcVerb>> = VERBS;

export const verbNames = (): readonly string[] => Object.keys(VERB_TABLE).sort();

/**
 * Type-level contract, derived from the table above (no codegen, nothing to keep
 * in sync): per verb, `params` is the typebox schema's static type and `result` the
 * handler's value type as it crosses the wire (see {@link Wire}: Dates arrive as ISO
 * strings). Handlers whose surface method returns a loose shape (e.g. `Record<string,
 * unknown>` wire objects) keep exactly that type; nothing here is hand-written.
 */
type VerbTable = typeof VERBS;

/** What `JSON.stringify` + `JSON.parse` make of a value: Dates become ISO strings, primitives (branded ones included) stay as they are, everything else is structural. */
export type Wire<T> =
  T extends string | number | boolean | bigint | null | undefined ? T
  : T extends Date ? string
  : T extends (...args: never[]) => unknown ? never
  : T extends readonly (infer U)[] ? Wire<U>[]
  : T extends object ? { [K in keyof T]: Wire<T[K]> }
  : T;

/** Every method name in the table. */
export type VerbMethod = keyof VerbTable & string;

type FanoutMethods = { [M in VerbMethod]: VerbTable[M] extends { readonly fanout: true } ? M : never }[VerbMethod];

/** Methods that fan out across workspaces when called without a root. */
export type FanoutMethod = FanoutMethods;

/** `rooted`: a call carrying a root (or any call on the web `/api/rpc`, which always resolves a project). `rootless`: a daemon call without root. */
export type VerbMode = 'rooted' | 'rootless';

/** Params of one verb as a client sends them. */
export type VerbParams<M extends VerbMethod> = VerbTable[M] extends RpcVerb<infer P, unknown> ? P : never;

type RootedValue<M extends VerbMethod> = VerbTable[M] extends RpcVerb<never, infer R> ? Wire<R> : never;

/** Value of one verb on the wire. A fan-out verb called rootless returns the {@link FanoutResult} envelope of its rooted value. */
export type VerbResult<M extends VerbMethod, Mode extends VerbMode = 'rooted'> =
  Mode extends 'rootless' ? (M extends FanoutMethod ? FanoutResult<RootedValue<M>> : RootedValue<M>) : RootedValue<M>;

/** The whole contract: method name to `{ params; result }` (rooted) plus `rootless` for the daemon's no-root form. */
export type VerbContract = {
  readonly [M in VerbMethod]: { readonly params: VerbParams<M>; readonly result: VerbResult<M>; readonly rootless: VerbResult<M, 'rootless'> };
};
