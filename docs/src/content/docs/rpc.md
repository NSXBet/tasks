---
title: "RPC API"
order: 9
---

# RPC API

Every tk client — the CLI, the web UI, the pi extension, the Luau client — talks to the same typed surface through **one dispatch table**. `@tasks/rpc` owns the wire protocol, the verb table, and a transport-agnostic dispatcher; `@tasks/daemon` owns the unix-socket transport (`tkd`). A method is addable in exactly one place: the verb table.

## Transports

| Transport | Used by | Lifetime |
|---|---|---|
| `tkd` unix-socket daemon | CLI (`tk web`, `tk daemon`), pi extension with `TK_EVENTS=daemon`, MCP clients (see [MCP on the daemon](#mcp-on-the-daemon)) | One daemon per user, serving any workspace (each frame names its `root`, or omits it for a [fan-out](#cross-workspace-fan-out) read; one cached surface per root); spawned on first connect, idles out after 10 min with zero connections, no event subscriptions and no running web host (`web.start` pins the daemon; `web.stop` or the server stopping itself re-arms the timer; `idleMs: 0` disables) |
| In-process dispatcher | web server routes | Web server owns a memoized surface lease per workspace |
| Web HTTP (`POST /api/rpc`, `GET /api/events`) | `@tasks/lua` Luau client (`packages/lua/luau/tk`) — lune scripts and Tern plugins such as `examples/tern/tk-board` | Talks to whatever `tk web` hosts; discovery reads the hosted-web row from `<root>/.tasks/runtime.json` |

The socket is `tkd.sock` in the OS temp directory (`TK_RUNTIME_DIR` relocates the directory, `TKD_SOCKET` overrides the full path) — never inside the repo, since macOS caps unix socket paths at ~104 chars. `tk web` bootstraps the daemon automatically; `tk daemon status` and `tk daemon stop` (plus `start` / `restart`) inspect or manage it without the web server.

## Web HTTP endpoints

`tk web` exposes the dispatcher over plain HTTP at `POST /api/rpc` — the same [envelope](#envelope) and [error kinds](#errors) as the socket, with two transport differences:

- `root` is **not** accepted from the client. The server injects the workspace it serves into every request; any client-supplied `root` is ignored. This keeps a browser page from pointing RPC calls at another workspace.
- Bodies are single JSON objects (not NDJSON lines), capped at 1 MiB (`413` above the cap); malformed JSON is `400`.
- `x-tk-project: <key>` (optional) names the project the call is for: a workspace key (`<folder-name>-<6hex>`, from the workspace registry (Architecture → Workspace registry) — `tk workspaces` lists them). The server resolves it through the registry, opens that workspace lazily and keeps it for its life. Without the header the server answers for its active workspace (what the legacy page relies on); an unregistered key gets `404 {"error":{"kind":"project_unknown",…}}`. The header, not an envelope field, because `RpcRequest` in `@tasks/rpc` is shared with the socket transports and carries no project.
- `x-tk-project: *` asks for **all projects**: the call is dispatched without a root, exactly as a rootless daemon request, so a [fan-out](#cross-workspace-fan-out) verb (`message.inbox`, `issue.list`, `board.get`, …) answers with the envelope `{ workspaces: [{ key, path, value }], skipped }` over every registered workspace (narrowed by the verb's own `workspaces` param). The workspaces open through the same per-key cache as `x-tk-project: <key>` (so their events reach `/ws`). A verb that is not fan-out fails `root_invalid` (`400`), as it does on the daemon. The web app types it with `VerbResult<M, "rootless">` (`rpcAll` in `packages/web-app/src/lib/rpc.ts`).
- Requests pass the web server's request guard first: `content-type: application/json` is required, the `Host` must name loopback (`localhost`, `127.0.0.1`, `[::1]`) or the address the server was bound to with `--host`, and a browser's `Origin` / `Sec-Fetch-Site` must be same-origin. A refused request gets `403 {"error":{"kind":"forbidden","message":…}}` — an HTTP-level answer, not an RPC envelope and not one of the RPC error kinds. See Architecture → Request guard.

```sh
curl -X POST http://localhost:21579/api/rpc \
  -H 'content-type: application/json' \
  -d '{"v":2,"id":"c1","method":"issue.list","params":{}}'
# → 200 {"v":2,"id":"c1","ok":true,"value":[ …issues… ]}
```

Watch events are served at `GET /api/events?after=<seq>&kinds=a,b` (kinds filter optional, comma-separated):

```jsonc
{ "events": [ { "seq": 7, "kind": "task.update", "at": "…", "issueId": "tasks-3", "data": { "actor": "…", … } } ], "dropped": 0, "workspace": "/path/to/repo" }
```

The page is read straight from the served workspace's event log (`.tasks/events.jsonl`, the same wire `tk watch` and the daemon tail) — no in-memory buffer. Each event is one log line as a `WatchEvent`, and `seq` is that line's durable log seq: pass the highest `seq` you have seen back as `after` to resume. A page holds at most 512 events (the first 512 after `after`); keep paging while a full page comes back. `kinds` accepts the spec kinds (`task.created`, `task.status`, `task.comment`, …) and the legacy names through the alias table (`issue.status_changed` → `task.status`, etc.). Since nothing is ever evicted, `dropped` is always `0`; it stays in the payload for client compatibility. `workspace` names the log being read: after a `POST /api/open` repoint it changes and seqs belong to the new workspace's log, so a client that sees a different `workspace` restarts from `after=0` (or reconciles with a fresh `issue.list`).

The browser shell gets the same events pushed: `GET /events` (SSE) carries a named `event: task` frame with the `WatchEvent` JSON for every line appended to the served workspace's log, from any writer (CLI, TUI, agents, the web itself). It sits beside the existing unnamed `data: reload` frames (dev shell edits, repoints) and named `event: review` frames (live worktree/branch diff); after a repoint the stream carries only the new workspace's events.

`GET /ws` upgrades to a WebSocket (the new app's live channel). The handshake is a GET the guard does not origin-check, and a socket's messages are readable cross-site, so a browser `Origin` that is not this server's own is refused with `403`. Messages, all JSON:

```jsonc
// server → client, once on connect: the server's active project
{ "type": "hello", "project": "tasks-a1b2c3", "projects": ["tasks-a1b2c3"], "seq": 0 }
// server → client, a task event: one event-log line, tagged with its project
{ "project": "tasks-a1b2c3", "seq": 7, "type": "task.update", "at": "…", "issueId": "tasks-3", "counts": { … }, "data": { … } }
// server → client, a review frame: a task's worktree or branch moved (the same {id, reason} the SSE `event: review` carries)
{ "project": "tasks-a1b2c3", "type": "review", "id": "tasks-3", "reason": "worktree" }   // reason: "worktree" | "branch"
// client → server: also watch a registered project the server has not opened yet
{ "type": "watch", "project": "other-9f8e7d" }
// server → client: ack ({type:"error", project, message} for an unknown key)
{ "type": "watching", "project": "other-9f8e7d", "seq": 41 }
```

A `review` frame has no `seq` (it is not a log line; `type: "review"` never collides with a log `type`). It fires for the served (active) workspace's task worktrees (a file change, debounced) and branch refs (a branch head moved); the client re-reads `review.get` / `review.taskview` for that `id`. Every opened project's tail is published to every socket; the client picks by `project`. `type` is the log line's `type` (`WatchEvent.kind`), `seq` its durable per-project seq. From the first socket on, the server also runs the [cross-project stream](#cross-project-event-stream) (`mergedTail` over every registered workspace, the tail behind the daemon's rootless `events.subscribe`) and forwards its events for every project it has not opened itself, in the same `{project, seq, type, …}` shape, so a page (the Inbox) hears every project without a `watch`. An event may arrive twice around the moment a project is opened (both tails); clients treat frames as invalidation hints, so a repeat is harmless.

## Envelope

One JSON object per line (NDJSON). Requests and responses both carry `v: 2` (`PROTOCOL_VERSION`).

```jsonc
// request
{ "v": 2, "id": "r1", "method": "issue.show", "params": { "id": "tasks-1" }, "root": "/path/to/repo" }
// response
{ "v": 2, "id": "r1", "ok": true, "value": { /* issue */ } }
// or
{ "v": 2, "id": "r1", "ok": false, "error": { "kind": "not_found", "message": "…" } }
```

- `id` is optional; the response echoes it when present. Transports assign one when the client omits it.
- `root` is required on every frame except `hello` and `workspaces.list`: dispatch rejects a missing or empty one with `root_invalid` — except that on the daemon a read verb marked **fan-out** in the [verb table](#verb-table) runs on every registered workspace instead (see [Cross-workspace fan-out](#cross-workspace-fan-out)). On the socket transport the daemon opens (and caches) a surface for that workspace, rejecting a path that is not a tasks workspace; the in-process web dispatcher resolves it to the served workspace.
- Result values are the surface's `Result` type verbatim: `{ ok: true, value }` nests inside the envelope's `value`, and `SurfaceError` kinds surface as wire errors unchanged.

## Handshake

Call `hello` first. It returns the contract versions and the full method list:

```jsonc
{ "tk": "tk", "protocol": 2, "verbs": 20, "methods": ["board.get", "comments.list", …] }
```

Clients must fail loudly on drift — `expectContract()` throws `ContractMismatch` when either version differs. `protocol` bumps on envelope changes (fields, error kinds); `verbs` bumps when methods, params, or result shapes change.

## Errors

| `error.kind` | Meaning |
|---|---|
| `method_unknown` | Method not in the table (client too new, or typo) |
| `param_invalid` | Params failed the verb's schema |
| `contract_mismatch` | `hello` negotiation failed |
| `root_invalid` | Root does not resolve to a tasks workspace |
| `internal` | Unexpected failure — message carries detail |

Any `SurfaceError` kind (e.g. `not_found`, `runtime`) passes through verbatim from the verb handler.

## Daemon methods

The daemon intercepts these frames itself; everything else falls through to the verb table.

| Method | Params | Result |
|---|---|---|
| `daemon.ping` | — | `{ pid, socketPath, roots, connections, eventSubscriptions, idleMs, uptimeMs }` — `roots` are the workspace roots currently holding open surfaces |
| `transport.bind` | `{ root }` | `{ root }` — sets this connection's default workspace root for MCP tool calls (see [MCP on the daemon](#mcp-on-the-daemon)); `root_invalid` when empty. Stored per socket, dropped on close |
| `daemon.stop` | — | Stops the daemon: hosted web, event subscriptions, and the registry row all shut down |
| `web.start` | `{ root, port?, host?, open? }` | Hosts the web UI for one workspace inside the daemon (port `0` binds ephemeral — tests; `host` is the bind address, default `127.0.0.1`, anything that is not an IP address or hostname is `param_invalid`); returns the live server (`url`, `port`, `host`, …). A live host is left running; `tk web` repoints it per workspace |
| `web.status` | — | `{ hosting: false }` or `{ hosting: true, url, port, host, … }` |
| `web.stop` | — | `{ stopped: boolean }` |
| `events.subscribe` | see below | No response value; event frames arrive unsolicited |
| `events.unsubscribe` | `{ subscription? }` | Omit to drop every subscription on the connection |

`events.subscribe` params:

```jsonc
{
  "subscription": "my-tag",        // required, non-empty; re-subscribing replaces the old loop
  "root": "/path/to/repo",         // the workspace whose event log to tail; omit for the merged cross-project stream (below)
  "kinds": ["task.status"],        // optional filter: log types, or legacy aliases (below)
  "ids": ["tasks-1"],              // optional filter, issue ids
  "label": "session-x",            // optional, issues carrying this label
  "after": 120,                    // optional: replay every log line with seq > after first (rootless: a cursor map, see below)
  "workspaces": ["tasks-1a2b3c"],  // optional, rootless only: limit the stream to these registry keys
  "interval": 5000                 // optional fallback poll interval, positive integer ms
}
```

Event frames share the connection, one per line:

```jsonc
{ "v": 2, "subscription": "my-tag", "event": { "seq": 42, "kind": "task.status", "at": "2026-10-18T19:33:00.000Z", "issueId": "tasks-1", "counts": { "open": 3, "blocked": 1, "readyToReview": 1 }, "data": { "from": "in-progress", "to": "ready-to-review", "actor": "yuri" } } }
```

**Source: the event log.** Events are the lines of `.tasks/events.jsonl` — one append-only log per workspace, written in-process by the command that made the change (CLI, web, TUI, any surface caller). There is no daemon broker: the daemon hosts each subscription as a tail of that log (`runWatchLoop`), the same reader `tk watch`, web `/events`, the TUI and the pi extension use. Each log line carries the envelope `{ seq, host, ts, task, type, actor, session?, data }`, and an event maps it 1:1: `kind` = `type`, `at` = `ts`, `issueId` = `task`, `seq` = the log `seq`, `data` = the line's `data` plus `actor` and (when set) `session`. `counts` (board counters) is attached to every delivered event.

| `kind` | written when | `data` |
|---|---|---|
| `task.created` | a task is created | `title`, `status`, `owner`, `assignee` |
| `task.status` | status changes (approvals are `to: approved\|rejected`) | `from`, `to`; `tk finish` adds `session`, `finishedAt`; a repeat finish is `from = to` with `refinish: true` |
| `task.owner` | owner or assignee changes (one event each) | `field` (`owner`\|`assignee`), `from`, `to` |
| `task.comment` | a plain comment is added (`kind: "note"`), or a review comment moves (`kind: "review"`, one per transition; a batched send is one `to: "sent"` per card) | note: `comment`, `author`, `body` · review: `comment` (also as deprecated `commentId`), `from`, `to`, `file`, `line`, `location`, `author`, `body` |
| `task.evidence` | an evidence blob is attached | `id`, `name`, `mime` |
| `task.worktree` | the worktree path or branch changes | `path`, `branch` |
| `task.pr` | `metadata.pr` changes — only the `tk pr` verbs write it; gh is never polled. `op` is `create` when a PR first appears (or its number changes), `close` when its state moves to closed, `state` for any other state move; a url-only change emits nothing | `op` (`create`\|`state`\|`close`), `number`, `url`, `state` (`open`\|`closed`\|`merged`), `head` (the task branch) |
| `task.report` | the counts-only `metadata.report` stamp changes (`tk finish`, `tk pr create`/`sync`, the web/TUI commit action) — the stat card data, never a diff | `changes` `{commits, files, additions, deletions}`, `head`, `at` |
| `task.update` | any other field changes | `fields` (sorted names; uncovered metadata keys as `metadata.<key>`) |
| `task.deleted` | a task is deleted | `title` |
| `run.changed` | a run is created or changes state | `runId`, `from`, `to` |

`seq` is the log's sequence number: monotonic and gap-free in the log, so a filtered subscription sees gaps — that is normal. Ordering authority is `seq`, never timestamps. A subscription starts at the log's current end (the start cursor is pinned before the `events.subscribe` reply, so a later write is never missed); pass `after` to replay first. A subscription's loop restarts automatically if it exits on its own, resuming after the last delivered `seq`; dropping the socket ends it.

### Cross-project event stream

`events.subscribe` **without `root`** tails every registered workspace's event log as one stream (`mergedTail` in `@tasks/surface`). With a `root` it behaves exactly as above.

```jsonc
// request: no root
{ "v": 2, "id": "s1", "method": "events.subscribe", "params": { "subscription": "inbox", "after": { "tasks-1a2b3c": 40 }, "workspaces": ["tasks-1a2b3c", "web-9f8e7d"], "kinds": ["task.status"] } }
// event frame: the single-workspace event plus its origin
{ "v": 1, "subscription": "inbox", "event": { "project": "tasks-1a2b3c", "path": "/path/to/tasks", "seq": 41, "type": "task.status", "kind": "task.status", "at": "2026-11-21T10:00:00.000Z", "issueId": "tasks-1", "data": { "from": "in-progress", "to": "ready-to-review", "actor": "yuri" } } }
// unreadable workspaces (sent whenever the set changes)
{ "v": 1, "subscription": "inbox", "skipped": [ { "key": "old-9f8e7d", "path": "/path/to/old", "error": { "kind": "root_invalid", "message": "..." } } ] }
```

- **Tag and identity.** Each event carries `project` (the registry key) and `path`; `seq` stays the workspace's own log seq, so `(project, seq)` identifies an event. `type` and `kind` hold the same log type. Issue ids are workspace-local: pair `issueId` with `project`. `counts` is not attached (board counters are per workspace).
- **Cursor.** A cursor is a map `{ "<key>": <seq> }` of the last seq seen per workspace. `after` takes that map to resume: a workspace in the map replays lines past its seq, one absent from it replays from seq 0, so `after: {}` replays everything. Without `after` the stream is live only: each workspace present at subscribe time starts at its log end (cursors pinned before the reply). A client keeps the map by recording `(project, seq)` of what it receives. Rootless `after` must be a map (a number is `param_invalid`), and a rooted `after` must stay a number.
- **Order.** Per-workspace order is `seq`. Across workspaces, events delivered together are merged by event time (`at`); events delivered in different wakeups arrive in wake order, so the stream is not globally time-sorted.
- **Registry changes.** The registry is watched: a workspace registered after subscribing joins and replays from seq 0 (everything in it is new to the subscriber), a removed one is dropped. A registered workspace that cannot be read (folder gone, no `.tasks/`) is reported in a `skipped` frame and retried on the fallback tick; it never fails the subscription. The frame has no `event`, so clients that only route `event` frames ignore it.
- **Filters.** `workspaces` (registry keys; unknown keys ignored), `kinds` (types or legacy aliases) and `ids` apply. `label` is not supported without `root` (`param_invalid`), and `workspaces` with a `root` is `param_invalid`.
- **Watching.** One `fs.watch` per workspace tasks dir plus one on the registry directory; a wake reads only the logs that changed. `interval` (default 2000 ms here) is the fallback tick that re-reads the registry and re-checks each log's last seq.
- **Restart.** If the tail exits on its own it restarts after a second from the last delivered cursor map.

There is no paged events read verb on the wire (the web server pages its own workspace with `readEvents`), so only the subscription is cross-project. `tk watch` and the web `/ws` forward are separate steps.

Legacy kind names are still accepted in `kinds` and expand to log types; they are never emitted (`ready.changed` and `counts.changed` no longer exist as events — `counts` rides on every event instead):

| legacy name | matches |
|---|---|
| `issue.created` | `task.created` |
| `issue.status_changed` | `task.status` |
| `issue.commented` | `task.comment` |
| `issue.deleted` | `task.deleted` |
| `issue.updated` | `task.update`, `task.owner`, `task.evidence`, `task.worktree`, `task.pr`, `task.report` |
| `ready.changed`, `counts.changed` | `task.created`, `task.status`, `task.deleted`, `task.update` |

`tk watch` subscribers keep per-subscriber cursors (`{ <host>: <last consumed seq> }` per subscriber name) in `.tasks/cursors.json`. Watch filters are queries: `task=`, `status=`, `owner=`, `type=`, `actor=`, `mine` — comma-joined clauses AND, `|` separates alternatives (`parseEventQuery` / `matchesEvent` in `@tasks/surface`).

VERBS 5 (from 4): event kinds became the log types, `seq` became the log seq, and `events.subscribe` gained `after`.

VERBS 6 (from 5): `task.pr` and `task.report` event kinds (the `issue.updated` alias covers both).

## MCP on the daemon

The same `tkd` socket also speaks the Model Context Protocol, served by the official SDK (`@modelcontextprotocol/server` 2.x, `packages/daemon/src/mcp.ts`). MCP over a unix socket reuses the stdio binding's framing — newline-delimited JSON-RPC — which is exactly the daemon's ndjson framing.

**Revisions.** The daemon uses the SDK's `serveStdio` entry over a custom `SocketTransport` (`ReadBuffer` + `serializeMessage`). The opening MCP message picks the era per connection: a 2026-07-28 request (per-request `_meta` envelope with `io.modelcontextprotocol/protocolVersion` and `io.modelcontextprotocol/clientCapabilities`, `server/discover`) is served stateless; a legacy `initialize` (e.g. 2025-06-18) is served as a normal handshake (`legacy: 'serve'`, the SDK default). The SDK fills `resultType`, `_meta.serverInfo`, and `ttlMs`/`cacheScope` on `tools/list`.

**One protocol per connection.** RPC frames are served until the first line whose JSON carries `"jsonrpc"`; from then on the connection is MCP for its lifetime and RPC frames on it are ignored (and the reverse: a connection that never sends a `jsonrpc` line stays RPC). This lets a bridge send `transport.bind` as an RPC establishment step before its first MCP line. MCP connections count as connections for idle accounting.

**Tools.** One tool per `VERB_TABLE` entry, named by `mcpToolName` (`issue.create` becomes `issue_create`), in sorted order, with the verb's `description` and its typebox `params` as the JSON input schema. The SDK's `fromJsonSchema` helper wraps the schema; no zod is involved. `web.*`, `events.*`, `daemon.*`, and `transport.bind` are not tools.

**Root.** MCP forbids relying on earlier requests for context, so the workspace root is a property of the transport binding (like a stdio process's cwd): `transport.bind { root }` sets the connection default, and every tool accepts an optional `root` string argument that overrides it per call. With neither, the call returns a tool error `root_invalid`.

**`tk mcp`.** MCP clients that only launch stdio servers use `tk mcp [--root <path>]` (`bridgeStdio` in `packages/daemon/src/bridge.ts`): it connects to or spawns the daemon, sends `transport.bind` as a plain RPC frame, waits for its `ok:true` reply (not forwarded), then pipes bytes both ways without parsing. See `integrations.md` for client registration.

**Results.** A call dispatches through `dispatchRpc`. Success returns `content: [{ type: 'text', text: <JSON, indent 1> }]`, `structuredContent` (the value; non-object values are wrapped as `{ value }`), `isError: false`. A failure returns `isError: true` with text `error <kind>: <message>` (tool errors are results, not JSON-RPC errors).

## Verb table

Every verb entry carries `params` (schema), `handler`, and a one-line model-facing `description` (what it does, key params, what it returns). The `description` is metadata, not wire contract: editing it never bumps `VERBS_VERSION`. It exists so a transport can derive a tool list from the table — the planned MCP surface registers one tool per verb using `description` plus the Typebox `params` schema.

MCP tool names: `mcpToolName(method)` replaces `.` with `_` (`issue.create` → `issue_create`; `hello` is unchanged), since MCP tool names must match `[A-Za-z0-9_-]`. `rpcMethodName(toolName)` is the reverse lookup against the verb table keys and returns `null` for an unknown name. Both are exported from `@tasks/rpc`; `verbNames()` is sorted, so a derived tool list has a deterministic order.

Verbs marked **fan-out** also accept `workspaces?: string[]` (registry keys); see below. Shared param schemas:

- **ListOptions** (`issue.list`, `issue.ready`): `status?`, `parent?`, `assignee?`, `type?`, `priority?`, `label?`, `sprint?`, `archived?`, `limit?`, `claim?`
- **CreateParams** (`issue.create`): `title` plus `description?`, `status?`, `priority?`, `type?`, `owner?`, `assignee?`, `due?`, `deferUntil?`, `parent?`, `labels?`, `notes?`, `design?`, `acceptanceCriteria?`, `estimate?`, `specId?`, `externalRef?`, `branch?`, `metadata?`, `attachments?` (`{path, metadata?}`), `deps?`
- **UpdateParams** (`issue.update`): `id` plus any CreateParams field (except `attachments`/`deps`) as a patch; optional fields accept `null` to clear

| Verb | Params |
|---|---|
| `hello` | — → `{ tk, protocol, verbs, methods }` |
| `board.get` | fan-out; `{ workspaces? }` → issues, sprints, active sprint, actor, now, `harnesses` (the agent harness registry, what `/api/board` adds; composed). `harnesses` added in `verbs: 14` |
| `issue.show` / `issue.children` / `issue.epic` / `issue.comments` / `issue.claim` / `issue.archive` / `issue.unarchive` / `issue.undefer` | `{ id }` |
| `issue.create` | CreateParams |
| `issue.update` | UpdateParams |
| `issue.list` / `issue.ready` | fan-out; ListOptions |
| `issue.blocked` / `issue.orphans` | fan-out; — |
| `issue.search` | fan-out; `{ text }` |
| `issue.query` | fan-out; `{ expression }` |
| `issue.stale` | fan-out; `{ days }` |
| `issue.status` | `{ id, status, reason?, noMerge?, force?, strategy? }` — closing an `approved` task lands its branch first (config `merge.strategy` / `merge.onClose`; `strategy` overrides the strategy, `noMerge: true` skips landing); a landing refusal or conflict fails the call and the task stays `approved`. Closing a task that is *not* approved fails while its branch has commits not on its base, unless `force: true`. `noMerge`, `force`, `strategy` added in `verbs: 9`. |
| `issue.finish` | `{ id, session }` |
| `issue.syncReport` | `{ id }` → `{ id, branch, baseBranch, pinnedBase, baseTip, ahead, behind, conflicts, conflictFiles, worktree, inProgress }` — read-only (`git rev-list` + `git merge-tree --write-tree`; no working tree is touched). Added in `verbs: 10`; the update itself is CLI-only (`tk sync`). |
| `issue.defer` | `{ id, until? }` |
| `issue.assign` | `{ id, assignee }` |
| `issue.priority` | `{ id, priority }` |
| `issue.labelAdd` / `issue.labelRemove` | `{ id, label }` |
| `issue.note` | `{ id, body }` |
| `issue.comment` | `{ id, body, toAgent? }` — `toAgent` prefixes the body with `@agent`, addressing the comment to the agent that finished the task (the Claude Code plugin delivers it as a `note`). `toAgent` added in `verbs: 15` |
| `comments.list` | `{ id }` → `{ comments, counts }` — review comments of one task as cards `{ id, location, file, line, endLine, evidence, author, body, status, replies }`; `counts` is `{ total, open, sent, resolved, dismissed, unresolved, label, allResolved }` (`label` renders `N open · K ✓`) |
| `comments.send` | `{ id, ids? }` → `{ sent, counts }` — explicit batched send: every `open` comment (or just `ids`) becomes `sent` in one transaction and is returned as cards; one summary issue comment records the batch. Nothing is delivered per-comment |
| `comments.status` | `{ id, comment, status }` — move one comment to `open` (reopen), `resolved`, or `dismissed`; `sent` is reachable only through `comments.send` |
| `review.get` | `{ id }` → `ReviewPayload` `{ id, branch, worktree, base, head, commits, files, counts, patch, patchError, evidence }` — the live changeset (worktree working tree vs base, else `base...branch`; the frozen snapshot once the branch is gone). `GET /api/review/:id`. Added in `verbs: 14`, as are all `review.*` and `workspace.*` verbs below |
| `review.taskview` | `{ id }` → `TaskViewPayload` `{ stats, changes, minimap, artifacts, evidence, sessions, workspace, comments }`. `GET /api/review/:id/taskview` |
| `review.file.read` | `{ id, path, side?, render? }` → `{ contents, blocks? }` — guarded read in the task worktree (the workspace root without one). `side` must be `"base"` (the exact bytes at the pinned base; `missing` when absent there) or omitted, else `validation`. `render: "doc"` on a markdown path adds `blocks: [{ line, endLine, html }]` (sanitized HTML); other paths ignore it. Escapes (absolute, `..`, NUL) are `escape`, unreadable files `missing` |
| `review.file.write` | `{ id, path, contents }` → `{}` — writes inside the task worktree only: `no_worktree` when the task has none, `escape` for paths leaving it |
| `review.thread.list` | `{ id }` → `ReviewThreadList` `{ threads, counts, allResolved }` — the review threads (each `{ id, filePath, line?, endLine?, side?, evidenceId?, status, comments[] }`). `comments.list` returns agent-facing cards instead |
| `review.thread.create` | `{ id, body, filePath?, evidenceId?, line?, endLine?, side?, anchor? }` → `ReviewThread` — needs a `filePath` or an `evidenceId` (`evidence:` prefix stripped; the path becomes `evidence:<id>`), else `validation`. `line` is floored and kept when `> 0`; `endLine` only when past `line`; `side` only `old` / `new`. `anchor` (added in `verbs: 17`) makes the thread a note on a quote — `{ kind: comment \| looks_good \| delete, quote, prefix, suffix, source?: { start, end, version }, block?, rendered? }` (`quote` raw source text, `prefix` / `suffix` up to 32 characters of context, `source` UTF-8 byte offsets and the document's git blob sha); a malformed anchor is dropped. The thread carries it back as `anchor`. A note on **diff lines** (the TUI diff review, `verbs: 19`) sends the usual `filePath`, `line` / `endLine` and `side` with the anchor: `quote` is the selected diff lines (joined with `\n`), `prefix` / `suffix` up to two lines of the same side around them; a note on a whole file has `anchor.scope: "file"` and no `line`, a note on the whole change `anchor.scope: "change"` on the placement `tk:change`; neither has a quote |
| `review.thread.reply` | `{ id, thread, body }` → `ReviewThread` |
| `review.thread.editComment` | `{ id, thread, comment, body }` → `ReviewThread` — rewrites the comment and stamps its `editedAt` |
| `review.thread.setStatus` | `{ id, thread, status: "open" \| "resolved" \| "dismissed" }` → `ReviewThread` — `sent` is not a target (it fails `param_invalid`); only `review.send` moves a comment to `sent` |
| `review.send` | `{ id, ids? }` → `{ sent: [{ id, location, author, body }], counts }` — the explicit batched send, in the shape the web island consumes (`comments.send` returns the surface cards) |
| `workspace.commit` | `{ id, message }` → `{ sha, report }` — `git commit --all` in the task worktree (never untracked files, never pushed); an empty message, a missing worktree or a git failure is `runtime` |
| `workspace.pr` | `{ id }` → `{ op, pr }` — the `tk pr create` path (opens, or refreshes the recorded PR); failures are `runtime` |
| `issue.duplicate` | `{ id, canonical }` |
| `issue.supersede` | `{ id, replacement }` |
| `issue.closeMany` | `{ ids, reason? }` |
| `issue.delete` | `{ ids }` |
| `issue.rename` | `{ from, to }` |
| `issue.attach` | `{ id, path, metadata? }` — records a path reference; bytes are not copied |
| `issue.attachEvidence` | `{ id, name, content, encoding?: "utf8" \| "base64", kind?: "mock" \| "before" \| "after" }` → updated issue — stores `content` as an evidence blob (`utf8` default; `base64` for binary). `name` must be a bare file name: it is the display name, the mime source (sniffed from the extension, as for `tk attach --evidence <file>`), and the slug identity — attaching the same name again replaces that evidence in place (same `ev-` id). A path-like or empty name fails with `validation`. `kind` tags what the evidence shows and is stored as `metadata.evidence_kind` on the blob entry; any other value fails naming the valid ones (`unknown evidence kind "sketch"; valid kinds: mock, before, after`) and stores nothing; omitted, a replaced evidence keeps the kind it had. Added in `verbs: 7`; `kind` in `verbs: 8`. |
| `issue.detach` | `{ id, path }` |
| `issue.detachBlob` | `{ id, ref }` |
| `deps.list` | `{ id, direction?: "up" \| "down" }` |
| `deps.add` / `deps.remove` | `{ id, target, type? }` |
| `deps.link` | `{ id1, id2, type? }` |
| `sprint.list` / `sprint.close` | — |
| `sprint.start` | `{ name, carry? }` |
| `sprint.add` / `sprint.remove` | `{ id }` |
| `sprint.move` | `{ id, target }` |
| `views.all` / `views.counts` / `views.stats` / `views.graph` | fan-out; — |
| `views.tree` | fan-out; `{ all?, status?, depth? }` |
| `views.duplicates` | fan-out; `{ minSimilarity? }` |
| `views.lint` | fan-out; `{ ids?, type?, status? }` |
| `workspaces.list` | — (no root needed) → `{ workspaces: [{ key, path, lastSeen }] }` — the machine-level [workspace registry](/architecture/#workspace-registry), most recently seen first. Named `workspaces.*` because `inbox.*` is taken by agent-run inbox entries |
| `message.send` | `{ id, body, session?, attachments? }` → `TaskMessage` `{ task, thread, from, author, session, at, body, attachments: [{ path, evidence? }], questions, replies, state, unanswered }` — an agent's message on a task (see [Task messages](#task-messages)); `:::question` blocks in `body` become `questions`; each attachment path is stored as evidence. Added in `verbs: 16`, as are all `message.*` verbs |
| `message.list` | `{ id }` → `{ messages, counts: { total, open, answered, openQuestions } }` — the task's messages, oldest first |
| `message.answer` | `{ id, thread, answers?, note? }` → `TaskMessage` — one reply: `answers` maps a question key to picks (`string[]`: label, 1-based number or unique prefix, normalized to labels) or text (`string`; on a choice question it is "Other"); at least one answer or a note. An unknown key or choice, several picks on a single question, or picks on a text question fail `validation`; an unknown thread `not_found` |
| `message.inbox` | fan-out; `{ all?, answered? }` → open agent messages that still ask something (`all`: plain open messages too; `answered`: answered messages too, their `updatedAt` the last reply's time), newest first by `updatedAt`: each a `TaskMessage` plus `id` (the task id), `title`, `status`, `updatedAt`; closed tasks are left out. `mergeFanoutLists` qualifies rows as `<key>:<id>`. `answered` added in `verbs: 19` (the web Inbox's Sent group) |
| `agent.deliveries` | fan-out; `{ session }` → `{ session, cursor, items: [{ seq, task, kind: comment|approved|rejected|note|answer|gate, at, actor, comment?, answer?, gate? }] }` — deliveries for an agent session: review on the tasks it finished, answers to the messages it sent (see [Agent deliveries](#agent-deliveries)). `answer` added in `verbs: 16` |
| `agent.ack` | `{ session, seq }` → `{ session, cursor }` — marks that workspace's deliveries up to `seq` delivered; the cursor never moves back |
| `runtime.list` | — |
| `runtime.activity` | `{ limit? }` |
| `inbox.list` | `{ all? }` |
| `inbox.read` / `inbox.archive` | `{ runId }` |
| `lease.acquire` | `{ name, holder, purpose?, ttlMs?, waitMs?, issue? }` |
| `lease.list` | — |
| `lease.release` | `{ name, holder }` |
| `lease.renew` | `{ name, holder, ttlMs? }` |

### Cross-workspace fan-out

The read verbs marked **fan-out** (`board.get`, `issue.list|ready|blocked|search|query|stale|orphans`, `views.*`, `agent.deliveries`, `message.inbox`) answer for every registered workspace when a daemon request carries no `root` (over MCP: no `transport.bind` root and no `root` argument). With a `root` they behave exactly as before and return the verb's bare value. Write verbs and id-addressed reads (`issue.show`, `issue.children`, `issue.epic`, …) are not fanned out: without `root` they still fail `root_invalid`. The web `/api/rpc` injects a root unless the request carries `x-tk-project: *` (see [Web HTTP endpoints](#web-http-endpoints)); then it fans out the same way.

```jsonc
// request: no root
{ "v": 2, "id": "r1", "method": "issue.ready", "params": { "limit": 5, "workspaces": ["tasks-1a2b3c"] } }
// response
{ "v": 2, "id": "r1", "ok": true, "value": {
    "workspaces": [ { "key": "tasks-1a2b3c", "path": "/path/to/tasks", "value": [ /* what a rooted issue.ready returns */ ] } ],
    "skipped":    [ { "key": "old-9f8e7d", "path": "/path/to/old", "error": { "kind": "root_invalid", "message": "not a tasks workspace: /path/to/old" } } ]
} }
```

- `workspaces` (optional) limits the call to those registry keys; unknown keys are ignored, so the result can be empty. It is removed before the verb handler runs and is ignored when `root` is given.
- Each `workspaces[]` entry holds the verb's normal value under `value` (an array of issues for list verbs, the board object for `board.get`, …), tagged with the workspace `key` and `path`. Entries follow registry order (most recently seen first). Issue ids are only unique within a workspace; pair them with `key`.
- A workspace that cannot be opened (folder gone, no `.tasks/`, unreadable store) or whose verb fails lands in `skipped` with the wire `error`; it never fails the call. Once params validate the result is always `ok: true`.
- Surfaces open lazily and in parallel through the daemon's existing cache, so a workspace is opened the first time something reads it and is reused by later rooted or rootless calls. Fan-out reads do not re-stamp the registry's `lastSeen`. Open surfaces live until the daemon exits (idle shutdown closes them all); there is no per-surface eviction.

The actor identity for mutations comes from the workspace (the daemon's store actor, `process.env.USER ?? 'unknown'`), not from the frame.

### Agent deliveries

`agent.deliveries` / `agent.ack` (verbs 13) are what the [Claude Code plugin](/integrations/#claude-code-plugin-review-wake) polls so a reviewer's actions reach the agent session that handed the task over. Logic: `packages/surface/src/events/agent-deliveries.ts`.

- Ownership comes from the event log: a task belongs to the session named in its latest finish line (`task.status` to `ready-to-review` carrying `data.session`, written by `tk finish --session`) until another session finishes it.
- Delivered kinds, for tasks the session owns at the time of the event: `comment` (a review comment moved to `sent`; `comment: { id, file, line, location, body, annotation? }` — `annotation: { kind, quote, endLine, side?, scope? }` on a note made on a quote, added in `verbs: 17`; `side` (`old` \| `new`) and `scope` (`file` \| `change`) on a note made on diff lines, added in `verbs: 19` — the wake renders those as a code review), `approved`, `rejected` (a `task.status` to that verdict), and `note` (a plain task comment whose text starts with `@agent`, the marker `tk comment <id> --to-agent` / `issue.comment` with `toAgent` adds; delivered with the marker stripped and `comment.file`/`line` null; added in `verbs: 15`).
- `gate` (`verbs: 20`): the end of a gated annotator review (`tk annotate --gate --session <sid>`); `gate: { decision: approved | annotated }` (a dismissal is recorded and never delivered). The annotator records two `task.comment` events of kind `gate` (`recordGate` in `@tasks/surface`): `phase: open` (written when the annotator starts with a session) makes that session the task's owner for deliveries — as a `tk finish --session` does — so the notes it sends and the verdict reach it even when it never finished the task; `phase: decision` follows the notes (`review.send`) and the `approved` status. The plugin reads `gate` together with the batch's `comment` and `approved` items and prints Plannotator's text instead of the review prompt (see [Claude Code plugin](/integrations/#claude-code-plugin-review-wake)).
- `answer` (added in `verbs: 16`): the person's reply to a [task message](#task-messages), delivered to the session the message recorded (`message.send`'s `session`), whoever finished the task; a message sent without a session goes to the task's owner. `answer: { thread, comment, message, questions: [{ key, kind, prompt, choices?, recommended?, answer: string[] | string | null }], note }` (`null`: unanswered); `actor` is the person who answered.
- The cursor is the subscriber `agent:<session>` in that workspace's `.tasks/cursors.json`. `agent.deliveries` is a read: it lists items with `seq` past the cursor (oldest first) until `agent.ack` moves the cursor to the last delivered `seq`.
- Rootless on the daemon it fans out over every registered workspace like the other fan-out reads; `tk deliveries --session <sid> [--wait <sec>] --json` flattens the envelope to `{ session, items: [{ project: { key, path }, …item }], skipped }` (one workspace registered under two spellings is read once; the CLI passes the `workspaces` filter so registry entries whose `.tasks/` is gone, or that sit under the OS temp dir unless `TK_STATE_DIR` is set, are not opened on every poll) and `tk deliveries ack --session <sid> --root <path> --seq N` acks one project.

### Task messages

`message.send|list|answer|inbox` (verbs 16) carry Plannotator's Inbox loop on a task (plan D5, D12): an agent sends the person a message, optionally with questions; the person answers in one reply; the answer goes back to the asking session through `agent.deliveries`. Logic: `packages/surface/src/operations/task-messages.ts`.

- Storage: a message is a review thread with `kind: "message"` in the task's `metadata.reviewThreads`; its root comment is the markdown body, each reply a comment rendering the answer, so `tk show` lists both. Old threads and readers are unaffected (`filePath` is `(message)`; `comments.list`, `review.thread.list` and comment counts skip message threads).
- Questions are `:::question` (one choice), `:::question-multi` (any number) and `:::question-text` (free text; also a block with no choices) blocks: the first line is the prompt, other lines context, `- [ ] label — why` (or ` - `) choices (`- [x]` settled), and `Recommended:`, `Stopped:`, `Holds up:` lines (a negative `Stopped: none` is dropped). Keys are `q1`, `q2`, … in order. Blocks inside code fences are ignored. Each question: `{ key, kind: single|multi|text, prompt, context?, choices?: [{ label, description?, settled? }], recommended?, stopped?, holdsUp? }`.
- State: `open` until a reply, then `answered` (`unanswered` lists the keys no reply covered); a thread resolved or dismissed without a reply is `closed`.

### Resource leases

Leases are advisory holds on shared machine resources (a simulator, a dev port,
a seeded database) coordinated through a plain `<workspace>/.tasks/leases.json`
book — any session on the machine can inspect and respect them without a
broker. tk serializes access by convention, not by proxying the resource.

- `lease.acquire` grants `{ ok: true, value: { name, holder, purpose, issue, grantedAt, expiresAt } }` or fails with kind `conflict` naming the current holder and time remaining. `waitMs` (capped at 300 000) long-polls server-side: the call re-checks the file every 250 ms until a grant or deadline. `issue` (optional) must resolve to a live issue — typos fail at acquire time with kind `not_found`.
- Holds are TTL-based (default 900 000 ms, range 1 s–24 h). `lease.renew` extends one's own hold from now; a stale renew can never extend a foreign session's hold (wrong-holder renew fails with kind `conflict`).
- `lease.release` drops one's own hold; releasing a name you don't hold fails `conflict`, an unknown name fails `not_found`.
- Expired holds vanish without ceremony: a crashed session's lease self-expires at its TTL, so nothing can deadlock a resource. Reads (`lease.list`) filter expiry in memory and never write.

## Deliberately excluded from RPC v1

- `surface.evidenceRead` — binary bytes; transports serve it as a blob route (web's `/api/issue/:id/blob/:ref`), not a JSON frame.
- `surface.watch` — server-push events; arrives as the events channel above, not a request/response verb.

The table is the single source of truth: if a verb isn't in it, no transport serves it.

## Typed clients

`verbs.ts` is also the type source: `verb(description, schema, handler)` records the typebox schema's static type as the entry's params and the handler's value type as its result, so the table needs no second declaration and no codegen. Type-only exports (`Wire`, `VerbMethod`, `VerbParams<M>`, `VerbResult<M, Mode>`, `VerbContract`, `FanoutResult<T>`) are available from `@tasks/rpc` and from the type-only entry point `@tasks/rpc/types`, which has no runtime exports; a browser bundle uses `import type` from it, so Vite never bundles the verb table or `@tasks/surface`.

```ts
import type { VerbParams, VerbResult } from "@tasks/rpc/types";

type P = VerbParams<"issue.show">;                  // { id: string }
type R = VerbResult<"issue.show">;                  // the issue as it arrives as JSON (Dates are strings)
type L = VerbResult<"issue.list", "rootless">;      // FanoutResult<issue[]>: the daemon's envelope without root
```

`VerbResult<M>` is the rooted value (a call with `root`, and a call on the web `/api/rpc` that names one project or none). `VerbResult<M, "rootless">` wraps a fan-out verb's value in `FanoutResult` and is the plain value for other verbs. Results go through `Wire<T>` (what `JSON.stringify` then `JSON.parse` makes of a value). Handlers are typed from the surface methods they call, so a result is only as precise as the surface operation (some views return `Record<string, unknown>` wire objects). The web app's `rpc(method, params, { project })` and `useRpcQuery` (`packages/web-app/src/lib/rpc.ts`) are typed from these exports; adding or changing a verb updates the client types with no further edit.

## Consuming from code

```ts
import { connectOrSpawn, RpcCallError } from "@tasks/daemon";

const client = await connectOrSpawn("/path/to/repo", {
  spawnTimeoutMs: 5000, // wait for a freshly spawned daemon's socket
  idleMs: 600_000,      // idle-exit delay used when this call spawns the daemon
  onClose: (err) => { /* daemon died */ },
});

try {
  const issue = await client.call("issue.show", { id: "tasks-1" });
  await client.stop();        // graceful daemon.stop + socket end
} catch (err) {
  if (err instanceof RpcCallError) console.error(err.method, err.kind, err.message);
} finally {
  client.close();             // hard destroy, no RPC
}
```

`connectOrSpawn` connects to a running daemon or spawns one, self-healing from a stale socket file or dead pid. `probeDaemon(timeoutMs)` inspects the running daemon without ever spawning one (returns `null` when none is alive). The pi extension opts into this transport with `TK_EVENTS=daemon`; otherwise it runs the in-process watch loop.

### Review verbs

The `review.*` and `workspace.commit|pr` verbs are the new app's Review screen over `/api/rpc` (types `VerbParams<"review.get">` etc. from `@tasks/rpc/types`). Each has the behaviour, guards and error kinds of its hand-written REST route (`/api/review/:id/…`, still served for `/legacy/`), because both call one implementation, `reviewOps` in `@tasks/review/data`. Error kinds they add on top of the RPC ones: `not_found` (no such task, thread or comment), `validation` (bad `side`, missing placement, empty commit message), `no_worktree`, `escape`, `missing` (the worktree file guard), `runtime` (git / gh failures). The REST routes map `not_found` and `validation` to their old `{ kind: "runtime" }` bodies. Blobs are not a verb: `GET /api/issue/:id/blob/:ref` stays a REST route with its security headers (`content-security-policy`, `x-content-type-options: nosniff`, `cache-control: no-store`). It names its project like every other call: `x-tk-project` header, or `?project=<key>` in the URL (an `<img>` cannot send headers; the new app's blob URLs use the query form); without either the active workspace answers.
