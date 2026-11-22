/**
 * RPC wire protocol — the stable contract between tk clients (CLI, web, the
 * pi/omp extension, daemon consumers) and tk servers (in-process dispatcher,
 * tkd unix-socket daemon).
 *
 * Versioning: `protocol` covers the frame shape (request/response fields,
 * error kinds); `verbs` covers the method table (names, params, result
 * shapes). Clients call `hello` first and must fail loudly on mismatch (see
 * {@link expectContract}) rather than guess field shapes.
 */

/** Frame version. Bump on envelope changes (fields, error kinds). */
export const PROTOCOL_VERSION = 2;

/**
 * Verb-table version. Bump when methods, params, or result shapes change.
 * 5: event kinds are the `.tasks/events.jsonl` line types (legacy names stay
 * accepted as subscription aliases), `seq` is the log seq, and
 * `events.subscribe` takes `after`.
 * 6: event kinds `task.pr` and `task.report` (the `issue.updated` alias
 * covers both).
 * 7: `issue.attachEvidence` — content (utf8 or base64) + name stored as an
 * evidence blob.
 * 8: `issue.attachEvidence` takes an optional `kind` (mock | before | after),
 * stored as the blob's `metadata.evidence_kind`.
 * 9: `issue.status` takes `noMerge`, `force` and `strategy`; closing an
 * approved task now lands its branch first, and closing a task that is not
 * approved is refused while its branch has unmerged commits (unless `force`).
 * 10: `issue.syncReport` — read-only branch standing against the base
 * (ahead/behind, predicted conflict, sync in progress).
 * 11: list/read verbs (`board.get`, `issue.list|ready|blocked|search|query|stale|orphans`,
 * `views.*`) take an optional `workspaces` key filter and, called without `root`
 * on the daemon, fan out across every registered workspace; new `workspaces.list`.
 * 12: `events.subscribe` without `root` is the merged cross-project stream
 * (`workspaces` key filter, `after` as a key → seq cursor map; events carry
 * `project` and `path`).
 * 13: `agent.deliveries` (fan-out) and `agent.ack`: review deliveries (comments
 * sent to the agent, approve, reject) for the agent session that finished a task,
 * with a per-session cursor.
 * 14: the Review verbs — `review.get|taskview`, `review.file.read|write`,
 * `review.thread.list|create|reply|editComment|setStatus`, `review.send`,
 * `workspace.commit|pr`; `board.get` also returns `harnesses`.
 * 15: `issue.comment` takes `toAgent` (addresses the comment to the finishing
 * agent); `agent.deliveries` items may be `kind: 'note'`.
 * 16: task messages — `message.send|list|answer`, `message.inbox` (fan-out);
 * `agent.deliveries` items may be `kind: 'answer'` (delivered to the session that
 * sent the message).
 * 17: `review.thread.create` takes an optional `anchor` (a note on a quote: kind,
 * quote, context, byte range, version); threads carry it back; review comment
 * cards and `agent.deliveries` comment items carry `annotation` ({ kind, quote, endLine }).
 * 18: `message.inbox` takes `answered` (answered messages too, for the Inbox's Sent
 * group).
 * 19: notes on diff lines — a thread's `anchor` may carry `scope` (`file` | `change`,
 * no quote); `annotation` adds `side` (old | new, the thread's side) and `scope`, so
 * the wake reads diff notes as Plannotator's code-review feedback.
 * 20: `agent.deliveries` items may be `kind: 'gate'` (`gate: { decision: approved | annotated }`):
 * the annotator's approval gate (`tk annotate --gate`); the gating session owns the task's deliveries.
 */
export const VERBS_VERSION = 20;

export type RpcErrorCode =
  | 'method_unknown' // method not in the table (client too new, or typo)
  | 'param_invalid' // params failed the verb's schema
  | 'contract_mismatch' // hello negotiation failed
  | 'root_invalid' // root does not resolve to a tasks workspace
  | 'internal'; // unexpected failure — message carries detail

/** Wire error for every failed frame. SurfaceError kinds pass through verbatim. */
export interface RpcWireError {
  readonly kind: string;
  readonly message: string;
}

export interface RpcRequest {
  readonly v: number;
  /** Correlation id; echoed on the response. Transports assign one when absent. */
  readonly id?: string;
  /**
   * Workspace root (absolute path). Required for every method except `hello`
   * and `workspaces.list`; dispatch fails with `root_invalid` when absent,
   * except that the daemon fans a read verb out across every registered
   * workspace instead. The global daemon serves whichever root each request names.
   */
  readonly root?: string;
  readonly method: string;
  readonly params?: unknown;
}

export type RpcResponse =
  | { readonly v: number; readonly id?: string; readonly ok: true; readonly value: unknown }
  | { readonly v: number; readonly id?: string; readonly ok: false; readonly error: RpcWireError };

/** `hello` result — the server's identity and supported versions. */
export interface HelloResult {
  readonly tk: string;
  readonly protocol: number;
  readonly verbs: number;
  readonly methods: readonly string[];
}

export interface ContractVersions {
  readonly protocol: number;
  readonly verbs: number;
}

/** Thrown by {@link expectContract} when the negotiated versions disagree. */
export class ContractMismatch extends Error {
  constructor(
    readonly client: ContractVersions,
    readonly server: ContractVersions,
  ) {
    super(
      `contract mismatch: client protocol ${client.protocol}/verbs ${client.verbs}, server protocol ${server.protocol}/verbs ${server.verbs} — upgrade one side`,
    );
  }
}

/** Client-side guard after `hello`: throws {@link ContractMismatch} on version drift. */
export const expectContract = (client: ContractVersions, hello: HelloResult): void => {
  if (hello.protocol !== client.protocol || hello.verbs !== client.verbs) throw new ContractMismatch(client, hello);
};
