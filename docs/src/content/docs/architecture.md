---
title: "Architecture"
order: 2
---
# Architecture

**Analysis Date:** 2026-11-12

## System Overview

```text
┌──────────────────────────────────────────────────────────────────────────┐
│                          Presentation Layer                              │
├──────────────┬───────────────┬─────────────────┬────────────────────────┤
│   tk CLI     │   tk-tui      │    tk web       │  pi/omp extension      │
│  (Bun bin)   │ (OpenTUI+     │  (Bun HTTP +    │  (tool registration    │
│ `packages/   │  React 19)    │  JSON API +     │   for coding-agent     │
│  cli/src/    │ `packages/    │  SPA shell      │   hosts)               │
│  tk.ts`      │  tui/src/     │ `packages/web/  │ `packages/pi-extention │
│              │  main.tsx`    │  src/server.ts` │  /src/index.ts`        │
└──────┬───────┴───────┬───────┴────────┬────────┴──────────┬─────────────┘
       │               │                │                   │
       ▼               ▼                ▼                   ▼
┌──────────────────────────────────────────────────────────────────────────┐
│                     Service Facade Layer — TasksSurface                  │
│      `packages/surface/src/surface.ts` (`createSurface()` factory)       │
│   operations/{create,query,mutate,deps,comments,sprint,attachments,      │
│   views}.ts · discovery `discover.ts` · watch loop `watch/`              │
│   runtime registry `runtime.ts` · wire envelope `envelope.ts`            │
└──────────────────────────────┬───────────────────────────────────────────┘
                               ▼
┌──────────────────────────────────────────────────────────────────────────┐
│                    Backend Resolution Layer (workspace)                  │
│   `packages/workspace/src/storage.ts` `openStorage()` — reads            │
│   `.tasks/config.json`, lazily dynamic-imports the chosen adapter        │
└──────┬──────────────────┬──────────────────────┬────────────────────────┘
       ▼                  ▼                      ▼
┌──────────────┐  ┌───────────────┐  ┌───────────────────┐
│ file adapter │  │ sqlite adapter│  │ postgres adapter  │
│ JSONL files  │  │ bun:sqlite /  │  │ pg                │
│ `packages/   │  │ node:sqlite   │  │ `packages/        │
│  file/src/   │  │ `packages/    │  │  postgres/src/`   │
│  index.ts`   │  │  sqlite/src/  │  │                   │
└──────┬───────┘  └───────┬───────┘  └─────────┬─────────┘
       │                  │                    │
       └──────────────────┴────────────────────┘
                          ▼
┌──────────────────────────────────────────────────────────────────────────┐
│              Ports + Result Layer (@tasks/application)                   │
│  `packages/application/src/ports/*.ts` (UnitOfWork, TransactionManager,  │
│  BlobStore, MigrationPort, Clock, IdGenerator, TimestampCodec)           │
│  `packages/application/src/result.ts` (ok/err) · `run-side-effects.ts`   │
└──────────────────────────────┬───────────────────────────────────────────┘
                               ▼
┌──────────────────────────────────────────────────────────────────────────┐
│                        Domain Layer (@tasks/domain)                      │
│  `packages/domain/src/issue.ts` — zod schemas, branded IDs,              │
│  Issue/Sprint/Agent/Run, beads wire codecs, status transition policy     │
└──────────────────────────────────────────────────────────────────────────┘
```

Side actors:

- **Blobs/attachments** flow through `BlobStore` ports: fs (`packages/workspace/src/attachments.ts` `FsBlobStore`), S3 (`packages/s3/src/index.ts`), or in-postgres (`packages/postgres/src/blob.ts`).
- **beads interop** (`packages/beads/src/index.ts`) migrates legacy beads `.beads/*.jsonl` workspaces into tasks storage (`migrateBeadsJsonl`) and powers workspace discovery (`searchPath`).
- **git** is reached only through `@tasks/git` (`packages/git`): worktrees, the derived changeset and diff, the merge predicate, commit and push. `gh` is reached only through `packages/surface/src/gh.ts` (the PR sidecar).
- **RPC + daemon**: `@tasks/rpc` holds the one verb table every transport dispatches through; `@tasks/daemon` (`tkd`) serves it over a unix socket (`tkd.sock` in `$TK_RUNTIME_DIR`, default the OS temp dir) and hosts `tk web`. See [RPC API](#rpc).
- **Review component**: `@tasks/review` (vendored from Hunk) renders the diff in the TUI and supplies the git-free models (comment lifecycle, task-view rail) the web island shares.

## Component Responsibilities

| Component | Responsibility | File |
|-----------|----------------|------|
| `@tasks/domain` | Pure model: zod schemas, branded IDs (`IssueIdSchema`, `SprintIdSchema`), Issue/Sprint/Agent/Run shapes, beads (`BdWire*`) wire codecs, `StatusTransitionPolicy`, `WireTimestampCodec`; review-record helpers (harness registry, review doors, agent/comments lines) | `packages/domain/src/review-record.ts`, `packages/domain/src/issue.ts`, `packages/domain/src/index.ts` |
| `@tasks/application` | Hexagonal core: ports (UnitOfWork, TransactionManager, BlobStore, MigrationPort, Clock, IdGenerator, TimestampCodec, composition root), `Result` type, migration declarations, run side-effect codes | `packages/application/src/index.ts`, `packages/application/src/ports/`, `packages/application/src/result.ts` |
| `@tasks/workspace` | Workspace config (`.tasks/config.json`), backend resolution with lazy imports, blob-store opening (fs/s3/postgres), attachment ingest | `packages/workspace/src/config.ts`, `packages/workspace/src/storage.ts`, `packages/workspace/src/attachments.ts` |
| `@tasks/file` | File backend adapter: JSONL persistence, `FileAdapter` implementing `UnitOfWork & MigrationPort`, beads-wire round-trip | `packages/file/src/index.ts` |
| `@tasks/sqlite` | SQLite backend adapter: schema + checksummed migrations (`001-initial`), driver swap `bun:sqlite` ↔ `node:sqlite` | `packages/sqlite/src/index.ts` |
| `@tasks/postgres` | Postgres backend adapter + in-DB blob store | `packages/postgres/src/index.ts`, `packages/postgres/src/blob.ts` |
| `@tasks/s3` | S3-compatible blob store adapter | `packages/s3/src/index.ts` |
| `@tasks/beads` | Beads JSONL compat: resolve/migrate/plan/record decode, workspace discovery, prefix inference | `packages/beads/src/index.ts`, `packages/beads/src/migrate.ts` |
| `@tasks/surface` | The single application service facade `TasksSurface`; workspace discovery; error classification; event wire (log + watch loop readers); runtime registry; web runtime probing | `packages/surface/src/surface.ts`, `packages/surface/src/store.ts`, `packages/surface/src/discover.ts` |
| `@tasks/cli` | `tk` command-line entry, arg parsing, output presentation, hooks (agent hooks, JSON hooks), review door (`tk review` -> TUI diff), updater | `packages/cli/src/tk.ts`, `packages/cli/src/presentation.ts`, `packages/cli/src/hooks.ts` |
| `@tasks/tui` | `tk-tui` terminal UI on OpenTUI/React 19; pure board model + graph algorithms in `store.ts`; panels in `app/` | `packages/tui/src/main.tsx`, `packages/tui/src/store.ts`, `packages/tui/src/app/App.tsx` |
| `@tasks/web` | `tk web` local web UI: Bun HTTP server, JSON API over the same surface, the legacy SPA shell (`/legacy/`), the `/ws` live channel, serving of the built new app, single-instance guard |
| `@tasks/web-app` | The new web app (Vite + React 19 + TanStack Router/Query + Zustand + Tailwind/shadcn); a static build that `tk web` serves at `/` — no server code of its own; its RPC client infers per-verb types from `@tasks/rpc/types` | `packages/web/src/main.ts`, `packages/web/src/server.ts`, `packages/web/src/app.html` |
| `pi-extention` | pi AND omp host extension: registers `tasks` tool, `tasks_ready`, `tasks_wait`, watch tools, `/tasks` command, watch widget, and the automatic review inbox | `packages/pi-extention/src/index.ts`, `packages/pi-extention/src/inbox.ts`, `packages/pi-extention/src/watch-manager.ts` |
| `@tasks/git` | Typed git adapter — the only git spawner: runners, enumerated commands, porcelain parsing, worktree resolver, lifecycle hooks + dependency install, merge-aware prune, landing (`gitLandBranch`: rebase / `--no-ff` merge / squash, safe base advance), `gitDiffPatch` | `packages/git/src/commands.ts`, `packages/git/src/resolver.ts`, `packages/git/src/prune.ts`, `packages/git/src/merge.ts`, `packages/git/src/hooks.ts` |
| `@tasks/review` | tk's review component (vendored Hunk slice): headless changeset/patch model, watch controller, OpenTUI diff view, comment lifecycle (`/lifecycle`) and task-view model (`/taskview`), task-store comment adapter, and the server-side review data layer (`/data`: payload, task view, guarded worktree IO, doc rendering, thread operations — `reviewOps`, called by the `review.*` / `workspace.*` RPC verbs and the legacy REST routes) | `packages/review/src/headless.ts`, `packages/review/src/watch.ts`, `packages/review/src/core/taskview/model.ts` |
| `@tasks/rpc` | Wire protocol (`PROTOCOL_VERSION`, `VERBS_VERSION`), the verb table (which also yields per-verb param/result types, exported type-only as `@tasks/rpc/types`) and the transport-agnostic dispatcher | `packages/rpc/src/protocol.ts`, `packages/rpc/src/verbs.ts`, `packages/rpc/src/dispatch.ts` |
| `@tasks/daemon` | `tkd` per-user unix-socket daemon: RPC (rooted, or fanned out across registered workspaces when rootless), `events.subscribe` (per workspace, or merged across all when rootless), hosted web | `packages/daemon/src/server.ts`, `packages/daemon/src/client.ts` |
| `@tasks/terminal-image` | Terminal image helper: CLI escapes (`terminalImageEscape`) and the TUI paint decision (`inlineImageMode` → `kitty` / `blocks` / `null` = `evidence:<id>` row; the TUI's `EvidenceImage` gates every evidence paint on it — detail pane, diff-view EVIDENCE entries and the artifact view's EVIDENCE mode). SVG evidence has no terminal encoding, so `rasterizeSvg` (`src/svg.ts`) turns it into PNG with a system rasterizer — `rsvg-convert`, else macOS `sips`; no npm dependency — before either path paints it: `tk show` via `rasterizeSvgImages`, the TUI via `paintableEvidence`. No rasterizer → the name plus `SVG_RASTER_HINT` | `packages/terminal-image/src/index.ts`, `packages/terminal-image/src/svg.ts`, `packages/tui/src/app/evidence-image.tsx` |

## Pattern Overview

**Overall:** Hexagonal (ports & adapters) with a single service facade consumed by four frontends, inside a Bun-workspace monorepo with TypeScript project references.

**Key Characteristics:**
- **One facade, four frontends.** CLI, TUI, web server, and the pi/omp extension all call `createSurface()` (`packages/surface/src/surface.ts`); no frontend touches an adapter directly.
- **Backends are pluggable and lazily loaded.** `.tasks/config.json` is the sole source of backend truth (`packages/workspace/src/config.ts:20` `StorageConfigSchema` discriminated union); `openStorage()` (`packages/workspace/src/storage.ts:66`) dynamic-imports `@tasks/file` / `@tasks/sqlite` / `@tasks/postgres`, so the default `file` backend never loads `pg` or `bun:sqlite`.
- **Domain purity.** `packages/domain` depends only on `zod`; adapters depend inward on `@tasks/application` ports; nothing in `domain`/`application` imports an adapter (verified import counts: `application` imports 13× from `@tasks/domain`, 0× from adapters).
- **Wire compatibility as a first-class concern.** Beads JSONL envelopes round-trip through `issueFromBdWire`/`issueToBdWire` codecs (`packages/domain/src/issue.ts`) and unknown fields are preserved (`wire_unknown_json` columns in `packages/sqlite/src/index.ts:32`).

## Layers

**Domain (innermost):**
- Purpose: entity schemas, branded ID types, wire codecs, status-transition policy.
- Location: `packages/domain/src/`
- Contains: `issue.ts` (the entity model), `review-record.ts` (harness registry, review doors, review-bundle links, the `tk finish` handoff line, agent/comments lines), `changes-card.ts` (stat card), `pr-record.ts` (PR mirror), barrel `index.ts`.
- Depends on: `zod` only.
- Used by: `application`, all adapters, `surface`.

**Application / Ports:**
- Purpose: define the persistence contract (`IssueUnitOfWork`, `UnitOfWork.withinTransaction`, `TransactionManager`), side-effect ports (`Clock`, `IdGenerator`, `TimestampCodec`, `BlobStore`, `MigrationPort`), and the `Result`/error vocabulary (`ValidationError`, `ConflictError`, `LifecycleError`, `RepositoryError`, `NotFoundError`, `MigrationError`).
- Location: `packages/application/src/` (`ports/`, `result.ts`, `run-side-effects.ts`, `run-codes.ts`).
- Depends on: `@tasks/domain`.
- Used by: every adapter + `surface`.

**Adapter:**
- Purpose: implement `UnitOfWork & MigrationPort` per storage backend.
- Location: `packages/file/src/index.ts` (JSONL), `packages/sqlite/src/index.ts`, `packages/postgres/src/index.ts`; blobs: `packages/workspace/src/attachments.ts`, `packages/s3/src/index.ts`, `packages/postgres/src/blob.ts`.
- Depends on: `@tasks/application`, `@tasks/domain`.
- Used by: `packages/workspace/src/storage.ts` (only, via dynamic import).

**Service facade:**
- Purpose: all business operations as one typed interface; transaction wrapping + error classification; workspace discovery; watch daemon; runtime registry.
- Location: `packages/surface/src/`.
- Depends on: `@tasks/application`, `@tasks/workspace`, `@tasks/beads` (discovery), `@tasks/domain`.
- Used by: `cli`, `tui`, `web`, `pi-extention`.

**Presentation:**
- Purpose: user-facing I/O. CLI dispatch + formatting; OpenTUI React app; Bun HTTP server + JSON API; agent-host tool registration.
- Location: `packages/cli/src/`, `packages/tui/src/`, `packages/web/src/`, `packages/pi-extention/src/`.
- Depends on: `@tasks/surface` (never adapters directly).
- Used by: end users / agent hosts.

## Data Flow

### Primary Request Path (CLI mutation)

1. `tk update tk-abc --status in_progress` — shebang entry, arg parsing, command dispatch (`packages/cli/src/tk.ts:1`).
2. `rootFrom(cwd)` — upward walk for `.tasks/`, falling back to the main git worktree (`packages/surface/src/discover.ts`; the single implementation, shared by the CLI, TUI, web, daemon and pi extension). The resolved root is then recorded in the machine-level [workspace registry](#workspace-registry).
3. `createSurface({ root })` → `openSurfaceStore` reads `.tasks/config.json`, resolves backend config, calls `openStorage()` (`packages/surface/src/store.ts:70`, `packages/workspace/src/storage.ts:66`).
4. Operation runs inside `SurfaceStoreImpl.transact()` → `adapter.withinTransaction(uow => ...)`; thrown errors are classified into `SurfaceError` kinds (`packages/surface/src/store.ts:38-64`, `packages/surface/src/errors.ts` `classifyMessage`).
5. Adapter persists (file: JSONL rewrite `packages/file/src/index.ts`; sqlite: SQL + audit row `packages/sqlite/src/index.ts`).
6. `Result` returns up the stack; `packages/cli/src/presentation.ts` formats for stdout, `run-codes.ts` governs process exit codes.
7. Event wire: both production openers (`openSurfaceStore` and the CLI main storage open) wrap the adapter with `withEventLog` (`packages/surface/src/events/recorder.ts`). After a transaction commits, its events are appended to `.tasks/events.jsonl` — see [Event wire](#event-wire-eventsjsonl).

### Event wire (`events.jsonl`)

Every committed write appends its events to one append-only log per workspace, `<root>/.tasks/events.jsonl`, written in-process by the command that made the change (no daemon, no broker).

- Envelope, one JSON object per line: `{ seq, host, ts, task?, type, actor, session?, data }`. `session` is present only when `TK_SESSION` is set. `seq` is strictly increasing and gap-free across concurrent writer processes on one host: appends take an in-process chain plus a cross-process `mkdir` lock (`.tasks/events.lock`, 5s acquire deadline, 10s stale takeover) and read the last seq under it (`packages/surface/src/events/log.ts`: `appendEvents`, `readEvents`, `lastEventSeq`).
- Emission: `withEventLog` decorates the `StorageAdapter`. Each mutator (`save`, `addComment`, `addDependency`/`removeDependency`, `delete`, `claimReady`, `saveRun`) snapshots the touched issue or run first; when the work returns ok, the after-state is read inside the transaction, and events are appended only after commit. A failed or rolled-back transaction appends nothing; an append failure is swallowed and never fails the committed write. `tk init`, `tk migrate`, `tk import`, `tk switch-backend` and the ephemeral scratch store are not wrapped, so bulk copies never flood the log.
- Event types are decided only in `packages/surface/src/events/derive.ts` (`deriveIssueEvents`, `deriveRunEvent`): `task.created {title,status,owner,assignee}`, `task.status {from,to}` (finish adds `session`, `finishedAt`, and `refinish: true` on a repeat finish; approvals are `to: approved|rejected`), `task.owner {field,from,to}`, `task.comment` (`kind: "note"` with `comment,author,body`, or `kind: "review"` with `comment,from,to,actor,file,line,location,author,body` per `reviewCommentLog` entry — a batched send is one `to: "sent"` event per card; `kind: "message"` with `comment,thread,from,session,author,body,questions` when a task message appears, and `kind: "answer"` with `comment,thread,session,author,body,message,questions[{key,kind,prompt,choices?,recommended?,answer}],note` per reply to one), `task.evidence {id,name,mime}`, `task.worktree {path,branch}`, `task.pr {op,number,url,state,head}` (`op`: `create` on a first PR or a new number, `close` when the state moves to closed, else `state`; a url-only change is silent), `task.report {changes,head,at}` (the counts-only stat card data when the `metadata.report` counts or head change; a restamp that only moves `at`, e.g. `tk pr sync`, is silent), `task.update {fields}`, `task.deleted {title}`, `run.changed {runId,from,to}`. Per issue they come in that order (created, status, owner, comment(s), evidence, worktree, pr, report, update, deleted), so a finish's `task.status` precedes its `task.report`. `metadata.pr` and `metadata.report` are covered keys: they never appear in `task.update.fields`.

### Task messages path

Agent `tk ask|say <id> --session <sid>` (verb `message.send`) → `packages/surface/src/operations/task-messages.ts` parses the `:::question` blocks and stores the message as a review thread with `kind: "message"` in the task's `metadata.reviewThreads` (plan D12: root comment `tkr-<thread>` = the markdown body; the registry record carries `from`, `session`, `attachments` (evidence ids), `questions`, and `replies[{commentId,author,at,answers,note}]`; `filePath: "(message)"` so every reader keeps the record). Review listings (`comments.list`, `review.thread.list`, `commentSummary`) skip message threads, and the review codec (`packages/review/src/core/review/commentStore.ts`) keeps fields it does not model in `extra`, so a review rewrite never drops them. The person `tk messages [-A]` (`message.list`, `message.inbox` fan-out) → `tk answer` (`message.answer`, one reply; picks resolved against the choices) → derive emits `task.comment` `kind: "answer"` carrying the asking `session` → `agent.deliveries` lists it for that session (not only the finishing one) → the Claude Code plugin submits "Answers to your questions" as the next prompt.

### Review wake path (Claude Code)

Reviewer action (web/TUI: `comments.send`, `issue.status` approved/rejected; `message.answer`) → `.tasks/events.jsonl` line → Claude Code plugin tick (`plugins/claude/hooks/deliver.ts`) runs `tk deliveries --session <sid>` → daemon `agent.deliveries` fan-out (`packages/surface/src/events/agent-deliveries.ts`: tasks whose latest finish session is `<sid>`, plus answers to messages `<sid>` sent, past cursor `agent:<sid>` in `.tasks/cursors.json`) → when idle, one `$.prompt.submit` per batch under an `mkdir` claim → `tk deliveries ack` (`agent.ack`) moves the cursor. See Integrations → Claude Code plugin.

### TUI Board Path

1. `tk-tui` — parse `--image-size`/workspace args, `rootFrom(cwd)`, `openTuiStore(root)` → `createSurface` (`packages/tui/src/main.tsx`).
2. `loadBoard()` — `surface.all()` full page + `surface.sprintList()` → `buildBoard()` derives counts/ready/blocked once per refresh (`packages/tui/src/store.ts:30`, `packages/tui/src/store.ts:389`).
3. Live refresh: `TuiStore.watch(onEvent)` tails `.tasks/events.jsonl` with `tailEvents` from the log's current end (no replay) and hands each line to `onEvent` as a `WatchEvent` (`toWatchEvent`: the log's own `seq`, `kind`, `data`), so a write from any process — CLI, web, agents, the TUI itself — reaches the board within about a second (`packages/tui/src/store.ts`). `App` coalesces a burst into one `loadBoard()` per 100 ms trailing window and shows a status-bar toast from `eventToast` (`packages/tui/src/events.ts`): `<id> ready for review` / `approved` / `rejected` on those `task.status` targets, `<id> · <author>: <body>` for a note comment (body cut to 60 cells), `<id> · review comment at <file>:<line>` when a review comment opens and `<id> · review comment sent` on send. Several toasts in one window collapse to the last plus ` (+N)`. Author, body and file pass through `sanitize` (ANSI CSI/OSC sequences and C0/C1 controls stripped) before they reach the terminal.
4. `App` receives the event → `refresh()` → `setBoard()`; all panels re-render from context (`packages/tui/src/app/App.tsx`).

### TUI Inbox Path

The Inbox view (`5` or `I` in the nav rail, `tk://inbox`, palette "go to Inbox") sits beside the other views and changes none of them. It lists open work across every registered project: rows of project (short key), id, status, title and age, newest updated first. Open work is every status except `closed`, `archived` and `deferred` (the task view's TASKS column set, `INBOX_PARKED_STATUSES` in `@tasks/surface`).

1. Data comes from the daemon, not the TUI's own store: `daemonInboxSource()` (`packages/tui/src/inbox.ts`) is the TUI's one daemon client use. It connects through `connectOrSpawn(undefined)` on first entry into the view (a daemon is spawned when none runs), and calls `workspaces.list` and rootless `issue.list` (the fan-out; see `rpc.md`).
2. Shaping is shared code in `@tasks/surface` (`packages/surface/src/inbox.ts`): `buildInbox` runs `mergeFanoutLists`, keeps open work and applies the project filter; `initialInboxFilter` and `skippedLine` are there too, so the web Inbox uses the same rules. `packages/tui/src/app/inbox.tsx` is rendering, keys and the refresh loop only.
3. Project filter: `p` opens a picker (all projects plus each registered project), `a` jumps to all; the header names the current filter. Started inside a registered workspace the filter starts on that project; started outside any, on all.
4. Live: the source subscribes to rootless `events.subscribe` (the cross-project stream) and re-reads the list after a 100 ms trailing debounce, like the board. It keeps a cursor map `{ <key>: <last seq> }` and resumes from it when the socket drops and reconnects. Projects the daemon could not read show as one dim line under the rows (`skipped N: key (kind)`).
5. Enter opens the task the way the task view opens one (`actions.openTask`) when it belongs to the project the TUI was started in. The TUI is bound to one workspace store for its lifetime, so a task of another project cannot open in place: a toast gives the `tk-tui <path>` command instead.

### Web Inbox Path

The web Inbox (`/inbox`, `/p/<key>/inbox`, key `6`, the sidebar's first entry; tk task tasks-k6bx) is Plannotator's Inbox attached to tasks (plan D5: a thread is a task). Code: `packages/web-app/src/features/inbox/` (page, thread, question card, markdown, model); the grouping is shared with the TUI in `@tasks/surface` (`buildMessageInbox`, `messageGroup`, `INBOX_GROUPS` in `packages/surface/src/inbox.ts`, imported by the web app through the `@tasks/surface/inbox` alias: that file and `fanout.ts`/`qualified-id.ts` are dependency-free).

1. Data: two fan-out reads over every registered project through `/api/rpc` with `x-tk-project: *` (`rpcAll` / `useRpcAllQuery`, typed `VerbResult<M, "rootless">`): `message.inbox {all, answered}` (open and answered agent messages) and `issue.list {status: "ready-to-review"}`. The web server dispatches those without a root (`ALL_PROJECTS` in `packages/web/src/server.ts`), with `listWorkspaces()` as the fan-out targets and the per-key project cache as the surface provider.
2. Rows: one per task; groups in Plannotator's order, plus tk's own: Stopped on you (an open question says `Stopped:`), Holding up work (`Holds up:`), Waiting on you (other open questions), New since you looked (an unread message that asks nothing), Ready to review (a `ready-to-review` task with no open question), Sent (answered; it waits on the agent), Quiet (read messages that ask nothing; closed by default). Newest first in a group. Each row: short project key, task id, title, who asked, age, unread dot, open-question count, Stopped / Holds up chips.
3. Filter: a select over the registry (all, or one project); `/p/<key>/inbox` starts on that project and the filter is the address (choosing a directory is a filter). `?t=<key>:<id>` is the open row.
4. Thread (right pane, also the task page's Comments tab → Messages): `message.list` for the task; each message's markdown body (`markdown.tsx`: React elements only, no HTML string) with a question card in place of each `:::question` block (`splitBody` follows the server parser's rules), the replies already sent, one reply box and one Send. Send makes one `message.answer` per open message with something to send (normally one), carrying every answered card (picks, text, "Other" words) and the note (a card's own note and a multi question's extra Other words fold into it as `Q2 note: …`, `Q2 other: …`); the reply goes to the asking session as an `answer` delivery. Drafts live in memory per message (switching rows keeps them).
5. Read state is this browser's (`localStorage` `tk.web.inbox.seen`: `<key>:<id>` → last look); the `inbox.*` verbs are read markers over agent runs, not task messages, so they are not used. Opening a row reads it; `u` / Mark unread takes the look back; a newer agent message makes it unread again.
6. Live: `/ws` forwards the cross-project stream (`mergedTail`, the tail behind the daemon's rootless `events.subscribe`) for every registered project the server has not opened, in the per-project frame shape; the client invalidates `["rpc", "*"]` on every event, so the Inbox follows every project. A new agent message toasts from any project.
7. A ready-to-review row with no message opens the Review screen: the task view with `?review=` set to the Inbox's ready-to-review rows (qualified ids, so the queue may span projects).

### TUI Review Path

1. `tk review <id>` boots the TUI at `tk://diff/<id>` (several ids boot `tk://task?review=<id>,<id>,…` instead: the task view on the first id, the ordered list kept as `AppState.reviewFilter` — the TASKS column's review filter, whose list logic (`filteredTasks`, `reviewTally`, `nextToReview`, `stepTask`) is pure code in `packages/tui/src/app/review-filter.ts`; `--web` opens the matching web URL from `reviewLink` in `@tasks/domain`). `resolveReviewSource` (`packages/tui/src/review/source.ts`) finds the task branch's worktree and diffs its working tree against the pinned changeset base (else the merge-base with the default branch) through `gitDiffPatch` in `@tasks/git`. The working-tree patch also includes untracked, non-ignored files as `/dev/null` new-file diffs (`git ls-files --others --exclude-standard -z`, then `git diff --no-index -- /dev/null <path>` per file), so a file the agent created but never `git add`ed shows in CHANGES, the diff, the minimap and the counts. Both commands are read-only: the user's index is never modified (no `add -N`, no temp index). The extra files are bounded: the first 200 untracked paths by name (`UNTRACKED_PATCH_LIMIT`), and files over 1 MiB (`UNTRACKED_MAX_BYTES`) are left out (they still count dirty). The range form (`from...to`, used for frozen changesets) never includes untracked files. No branch linking step is needed after `tk work <id>`.
2. A task with no branch resolves to an empty source (`empty: "no-branch"`); the diff, artifact and task views show `no branch yet — run tk work <id>`. The workspace working tree is never diffed.
3. Live re-render: `startReviewWatch` (`packages/tui/src/review/live.ts`) runs the vendored debounced watch controller. The TUI subscribes through the git-free `@tasks/review/watch` entry, and tk supplies the plan and the signature (through `@tasks/git`). The plan is hybrid (the worktree tree minus `node_modules`/`.git`, the branch's loose ref file, and `packed-refs`). The signature is the branch head plus a hash of the tk patch. A change re-resolves the source and merges it into the session, keeping the selected file by path and clamping the hunk index; there is no refresh key. Task-store events only reload review threads, unless the task's branch or pinned base changed. `startReviewWatch` resolves to a `ReviewWatchHandle { stop, watching }`; `watching` is true only when a controller was created, and the diff view shows `watching worktree — re-derives as commits land ●` exactly while it is (never in the compact modal or the artifact view). With `z`, the source is re-derived with `--unified=25` (`gitDiffPatch` option `contextLines`), and live refreshes and edit saves keep that context.
4. In-view edit: in the diff view, `j` selects a hunk and `e` opens an inline buffer under the diff, prefilled with the hunk's new-side lines read from the worktree file (`packages/tui/src/review/edit.ts`). `ctrl+s` splices the buffer back over that line range, keeping the file's line endings and trailing newline, then re-derives the diff; `esc` cancels without leaving the view. `guardWorktreePath` refuses empty, absolute, NUL-containing, `..`-escaping and symlink-escaping paths (it realpaths the nearest existing ancestor). A save is refused as stale when the on-disk region changed after the buffer opened. Binary and deleted files have no edit range, and the compact diff modal never edits. Review-comment edit is `E`.
5. Comments: `c` / `R` / `E` / `x` / `D` / `S` go through `taskStoreCommentStore` (`@tasks/review`) into `metadata.reviewThreads` on the task record, the same store `tk show` reads through `reviewComments` in `@tasks/surface`. `x` / `D` call `setThreadStatus` (✓ done → resolved, ✕ remove → dismissed, either on a closed comment → open) and `S` calls `sendOpen` (one batch of every open comment); each move lands in `metadata.reviewCommentLog`. The thread rail lists the selected file's threads by path under a `COMMENTS · N open · K ✓` / `All resolved` header computed over all of the task's threads. Controls, badges (`open`, `→ sent`, `✓ resolved`, `✕ dismissed`), the header label and the send count come from `@tasks/review/lifecycle` (type-import-only, so the web island can share it). Review keys are inert while the composer, help or palette is open.
6. Task-view model: the task view's rail and artifact list in both the TUI and the web derive from `@tasks/review/taskview` (`packages/review/src/core/taskview/model.ts`, type-import-only). `patchFileStats` parses the tk patch once into per-file `{ path, status A|M|D|R, additions, deletions, hunks }`. `changesTree` builds directory and file rows (directories first at each level), where a row needs review while its location has no thread or any open/sent thread, and a directory needs review when any file under it does. `minimapBars` gives one bar per hunk, sized against the largest hunk and toned `add`/`del`. `artifactGroups` turns the task's attachments into typed counts `{ src, edit, new, other }` and the `IN CHANGES` / `UNREFERENCED` groups, each row carrying its open+sent comment count. `docBlocks` splits markdown into commentable blocks (1-based line ranges) without splitting inside fences. `threadLocation` (`evidence:<id>` or the file path) is the comment key every view uses. In the TUI, `ReviewSource` (`packages/tui/src/review/source.ts`) carries `stats` (`patchFileStats` of the same patch), the matched `worktree` path and `dirty` (`gitDirtyCount`), so every live re-derive refreshes the task view's CHANGES, MINIMAP and WORKSPC tabs; SESSIONS reads `surface.taskSessions(id)` on each board refresh. The TUI artifact view (`packages/tui/src/app/artifact.tsx`, `AppState.artifact`) reads one artifact through `readGuardedFile` (`packages/tui/src/review/edit.ts`, on the same `guardWorktreePath` as hunk edits, capped at 2 MB) from the source's worktree, else the workspace root, re-reading on each live re-derive. It renders `CODE` as numbered lines and `EVIDENCE` through `EvidenceImage`; a markdown path (`isDocPath`) opens the annotator instead (see [TUI annotator](#tui-annotator)); its comments go through `openReviewComposer` with an explicit placement (`line`, or `evidenceId`) into the same `createThread`.

### TUI annotator

Plannotator TUI's document annotating (`plannotator-tui`: `layout.rs`, `srcmap.rs`, `app/selection.rs`, schema `anchor.rs` / `resolve.rs`, `export.rs`), copied into the TUI. The view (`packages/tui/src/app/annotate.tsx`, `ViewKind` `annotate`, `AppState.annotate = { issueId, path | null }`) opens from the task view (`a`: the description), from a markdown artifact (`openArtifact` redirects `.md` paths), from `tk://annotate/<id>[?file=<path>]`, and from `tk-tui annotate <file|task> [--task <id>]` (`packages/tui/src/annotate/launch.ts` maps a file inside a task's recorded worktree to that task). Files are read with `readGuardedFile` like the artifact view and re-read on every live re-derive; the description follows board refreshes.

1. **Blocks** (`annotate/blocks.ts`): a line scanner splits the source into top-level blocks with exact string ranges — ATX/setext headings, fenced code (info string), quotes, lists with nested and continuation lines, tables, rules, paragraphs.
2. **Render with a source map** (`annotate/render.ts`): each block renders once into width-independent logical lines of cells `{ ch, w, off, tone, attrs }`. The renderer is tk's own, so every rendered character records the source offset it came from as it is produced (Plannotator renders through a library and aligns by a diff instead): markers the reader does not see are dropped, decoration (bullets, the quote bar, table borders, the code bar and its language label) has `off: null`. Renders are cached by block kind and text with offsets relative to the block start, so a block that moved reuses its render.
3. **Row map** (`annotate/layout.ts`, `DocLayout`): the cached lines are wrapped to the current width — word wrap with hanging indents, code by character beside the bar, tables clipped — with gap rows between blocks. Every screen cell knows its block and source offset: `rangeOver` turns selected cells into a source range (smallest offset to just past the largest), `locate` turns an offset back into a position (sorted index), `searchLayout` matches over the text as shown. Motions (`h j k l w b e 0 $`) walk the rows. The layout is rebuilt on resize; renders are not.
4. **Selection** (`annotate/selection.ts`): anchor/head positions, `V` whole rows, mouse drag (the document box's `onMouseDown` / `onMouseDrag` / `onMouseUp`, screen coordinates minus `screenX` / `screenY` and the gutter); `selectionRange` is the source range.
5. **Anchors and notes** (`@tasks/review/annotate`, browser-safe: `anchor.ts`, `feedback.ts`; placement in `packages/tui/src/annotate/notes.ts`): `makeAnchor` stores the quote (raw source), 32 code points of context each side, the UTF-8 byte range, the document's git blob sha (pure SHA-1) and the block hint; `resolveAnchor` keeps the stored range while it still holds the quote between its context, else ranks every occurrence of the quote by matching context, then distance to the block hint; no occurrence = an orphan, drawn `⚠ outdated` and kept. A note is a review thread created with `createThread({ filePath, line, endLine?, body, anchor })` — `filePath` is the repo-relative path or `tk:description` — stored as `anchor` on the `metadata.reviewThreads` record (`ReviewThreadRecord.anchor`, parsed defensively by `parseAnchor`, absent on line and file comments). `a` / `d` store a default body (`Looks good.` / `I don't want this.`); remove is `dismissed`; editing a sent note reopens it.
6. **Send**: `E` calls `sendOpen(issueId, ids)` for the document's open notes (`R` first moves its sent notes back to open). The send logs `open → sent` per thread; `events/derive.ts` adds the card's `annotation { kind, quote, endLine }` to the `task.comment` event, `agent-deliveries.ts` carries it on the delivery's `comment`, and the Claude Code plugin's `formatPrompt` renders quote-anchored comments with `annotationFeedback` (`# Annotations on <file>`, `## Annotation N (line X)`, `Comment on:` / `Looks good:` / `Remove this:`), a byte-identical copy of `@tasks/review/annotate`'s renderer (a test pins them); plain line comments keep the numbered list.
7. **Headless snapshot** (`annotate/snapshot.ts`, `snapshotDocument(source, { cols, rows, scroll, notes, selection })`): one frame as plain text with note and selection ranges marked under their rows, for tests.

8. **Terminal surface** (`annotate/terminal.ts`, `tk-tui annotate --terminal [--surface <ref>] [--lines N] [--backend cmux|herdr|tmux] --task <id>`; herdr-annotate's "terminal text"): `main.tsx` captures a pane's text before the store opens, read-only and without a shell, through the multiplexer picked by environment (`CMUX_SURFACE_ID`/`CMUX_WORKSPACE_ID` then `HERDR_ENV` then `TMUX`): cmux `cmux read-screen [--surface <ref>] --scrollback --lines N`, herdr `herdr pane read <pane> --source recent --lines N --format text` (pane = `--surface` or `HERDR_PANE_ID`), tmux `tmux capture-pane -p [-t <ref>] -S -N`. The text becomes one fenced code block (`terminalSource`), the `AnnotateTarget` carries `terminal { name, text }` and the thread placement `tk:terminal:<ref>:<timestamp>`; notes are ordinary quote-anchored threads on the task, sent by `E` like any other. The capture is kept in `<tasksDir>/terminal/<ref>-<timestamp>.txt` so the anchors can be resolved against the same text later. Tests inject a fake runner or a fake binary on `PATH`.

OpenTUI 0.5.11 has a `MarkdownRenderable` (built on `marked`, markers concealed) but exposes no cell → source map, so the annotator draws each row itself as `<text>` spans (`fg` / `bg` / `attributes` per run of cells) inside a box that takes the mouse events; terminal widths come from `Bun.stringWidth`. The surfaces still to plug in (diff, gate) supply an `AnnotateDocument` (`issueId`, thread `path`, `name`, `source`).

**Last reply** (`tk-tui annotate --last [--session <sid>] [--task <id>]`, the palette, `tk://annotate/<id|_>?last=<session|->`; `AnnotateTarget.reply`). `annotate/transcript.ts` is the host reader: `TranscriptHost { lastReply(session, dirs), recent(dirs, limit) }`, with `claudeCodeHost(configDir)` the only host (`$CLAUDE_CONFIG_DIR` or `~/.claude`; other hosts add an implementation and join `transcriptHosts()`). It finds `projects/<slug>/<session>.jsonl` for the workspace root, then each task worktree (the agent usually ran in one), then any project; `slug` replaces every byte outside `[A-Za-z0-9-]` with `-`, and session ids must match `[A-Za-z0-9_-]` since they become file names and paths. `lastReplyOf` is the pure parser: the newest `assistant` line with text (lenient per line; progress / system / snapshot / queue / attachment lines, sidechains and hidden entries skipped; lines sharing `message.id` are one message), its first line's `uuid` the message id; a rewound branch is not walked. The picker is the 25 newest transcripts across those projects that hold a reply (only the last 4 MB of each is read). `ReplyView` (`app/annotate.tsx`) resolves the session, the reply and the task (`--task`, else `taskFinishedBy`: the issue whose record has `agent_session` = the session with the newest `finished_at`) and plugs the reply in as `AnnotateDocument { issueId, path: tk:reply:<session>:<uuid>, name, source }`. Notes are the usual anchored review threads; a new reply has a new path, so notes on an earlier reply stay with it. Delivery: `selectDeliveries` (`agent-deliveries.ts`) sends a `sent` review comment whose file is a reply path (`replyPath` / `replySessionOf`) to the session the path names, whoever finished the task (the finish owner does not get it); the plugin's `formatPrompt` heads such blocks `# Annotations on your last reply`, prefixed by "These notes are about your last reply", and ends with "answer or act on these notes in your next turn" rather than the finish steps.

### Changes stat card path

Chat-facing surfaces (`tk finish`, `tk changes`, `tk show`'s fallback) print a counts-only stat card built by `statCardLine` (`packages/domain/src/changes-card.ts`), never a patch. `resolveChanges` (`packages/surface/src/operations/changes.ts`) picks the counts by a fallback ladder: closed + frozen `metadata.changeset` snapshot (no git) → live `deriveChangeset` from the branch and pinned base → the `metadata.report` cache (stale) → a frozen snapshot on a reopened task (stale) → none. `metadata.report = { changes: { commits, files, additions, deletions }, head, at }` is a counts-only stamp written by `finishIssueUow` in the same save as `agent_session`/`finished_at` (via `reportStampFor`; non-fatal, never writes `changeset.head`, so finish still never freezes) and restamped by the PR verbs `tk pr create` / `tk pr sync` in their one save. On the event wire `report` is a covered metadata key: a changed stamp appends one `task.report` (the stat card data) and never a `task.update`.

### Handoff line path

`tk finish` ends with one line built in `packages/domain/src/review-record.ts`: `sessionReviewIds(issues, session)` picks the ids whose `metadata.agent_session` is the finishing session and whose status is `ready-to-review`, ordered by `metadata.finished_at`; `handoffFor(ids, webBase, workspace)` turns them into `{ ids, command, web, markdown }` using `reviewLink`. The CLI (`packages/cli/src/tk.ts`, the `finish` branch) reads the issue list after the finish transaction, puts the object on `--json` as `handoff`, and `formatHandoff` (`packages/cli/src/presentation.ts`) prints the markdown line — or an OSC 8 hyperlink when `supportsHyperlinks` recognises the terminal. Nothing is stored: the line is derived from the session stamps every time. The agent extension has no finish operation — agents in pi/omp run `tk finish` through their shell, so the line reaches them as command output.

### PR sidecar path

Landing (only `tk close` on an approved task calls it; there is no standalone merge command) is `landIssueUow` / `landOnClose` in `packages/surface/src/operations/merge.ts` over `gitLandBranch` in `@tasks/git`: status/strategy/config policy and the `metadata.landed` record live in surface, git mechanics (temp-worktree merge/squash, rebase in the task worktree, safe `ff-only` / compare-and-swap base advance, abort on conflict) in git. `changeStatus` calls `landOnClose` inside its transaction before the freeze and prune, so a refused landing throws and rolls the close back; `pruneClosedWorktree` takes the `landed` record as proof of merge for squash. `refuseUnlandedClose` is the matching guard for a not-approved close (unmerged branch commits, unless `force`). RPC: `issue.status` takes `noMerge`, `force`, `strategy` (`verbs: 9`); there is no standalone merge verb.

Rounds and by-hand landings live in `packages/surface/src/operations/rounds.ts`: `startFreshRound` (the reopen policy, `reopen.mode` from `@tasks/workspace`, called by `changeStatus` and the CLI's `reopen`; archives the landed round into `metadata.rounds[]` and prunes the merged branch/worktree through `pruneClosedWorktree`), and `detectOutsideLanding` / `recordOutsideLanding` / `recordOutsideLandings` (D17: `metadata.landedOutside`, a note, once; called from close, show, finish and the `tk landed` sweep). `landOnClose` skips a task carrying `landedOutside`.

Sync (`tk sync`) mirrors it: git primitives in `packages/git/src/rebase.ts` (`gitBranchStanding` via `rev-list` + `merge-tree --write-tree`, `gitRebaseOntoBase` / `gitRebaseContinue` / `gitRebaseAbort`, `gitRebaseInProgress`), the use case in `packages/surface/src/operations/sync.ts` (`syncReport`, `syncIssueUow` re-pinning `changeset.base`, `branchBehind`, and `refuseSyncInProgress`, which `changeStatus`/`tk close` and `finishIssueUow` call), the CLI a thin wrapper. A worktree mid-rebase has a detached HEAD, so it is found by its recorded path. RPC: the read verb `issue.syncReport` (`verbs: 10`); the update stays CLI-only.

A task has at most one PR, mirrored on the record as `metadata.pr = { number, url, state }` (`state` is `open`, `closed` or `merged`; `PrRecord` / `readPrRecord` in `packages/domain/src/pr-record.ts` validate it: positive integer number, `http(s)://` url, known state). gh is the remote truth and is read only inside an explicit verb — no poller. `packages/surface/src/gh.ts` (not the git adapter) is the only place tk runs `gh` (`ghPrView`, `ghPrListOpenForHead`, `ghPrCreate`, `ghPrClose`, `ghPrMerge` — the merge method is a closed `merge | squash | rebase` enum, never `--admin` or `--delete-branch`), over the `@tasks/git` `ProcessRunner` with argv arrays (title/body as single `--title=` / `--body=` tokens). The push goes through `gitPushBranch` in `@tasks/git`. `prCreate` / `prSync` / `prShow` (`packages/surface/src/operations/pr.ts`) read the issue in one short transaction, run git/gh outside it, then save `pr` (plus a fresh `report` stamp) in a second short transaction that re-reads the issue. `prClose` / `prMerge` follow the same shape: a `ghPrView` precheck on the recorded number, the mutating call only when the remote state differs, one more `ghPrView`, one short save of `pr`; they never touch the branch, the worktree or the task status (pruning stays `tk close`'s job behind `gitIsMergedToBase`). `formatFinish` and `tk changes` read the PR line from the record (`readPrRecord` + `prLine`) and never call gh. The save reaches the wire as one `task.pr {op, number, url, state, head}` line (`pr` is a covered metadata key, so never a `task.update`), plus `task.report` when the restamp changed the counts.

### The wire (log readers)

The event wire has one writer path and one reader path; there is no daemon broker.

- **Writers** append through the recorder: `withEventLog` wraps every opened adapter (`openSurfaceStore` and the CLI main open), so any committed write — CLI, web, TUI, pi extension, daemon-hosted RPC — lands in `.tasks/events.jsonl` (see [Event wire](#event-wire-eventsjsonl)).
- **Readers** tail the same file. `runWatchLoop` (`packages/surface/src/watch/core.ts`) is the shared loop: it pins its start cursor (`subscription.after`, else `lastEventSeq` — no replay burst), then each tick runs deferred-issue wakeups (their writes reach the log as `task.status` / `run.changed` like any other write), reads lines past the cursor (`readEvents`), filters by kind (legacy names expand through `KIND_ALIASES`), ids and label (labels looked up once per task per tick), attaches board `counts`, and delivers each line as a `WatchEvent` whose `seq` is the log seq (`toWatchEvent`, `packages/surface/src/events/query.ts`). Between ticks it waits on `fs.watch` of the tasks dir (`waitForAppend`, `packages/surface/src/events/tail.ts`), so a reader wakes within ~100 ms of an append; the interval is only the fallback. `tailEvents` is the bare primitive (`{ after, onEvents }` → `{ stop, done }`) for consumers that need no wakeups or counts.
- **Consumers:** `tk watch` (frame mode via `runWatchChild` / `spawnWatchChild`), the daemon's `events.subscribe` (one `runWatchLoop` per socket subscription, cursor pinned before the reply), the web server (one `tailEvents` on the served workspace's log pushes each line down `GET /events` as an `event: task` SSE frame and is restarted on a `POST /api/open` repoint; `GET /api/events` pages read the log directly with `readEvents`, 512 per page — `packages/web/src/server.ts`), and the pi/omp extension (`packages/pi-extention/src/watch-manager.ts`). The TUI board (`TuiStore.watch` → `tailEvents`, debounced `loadBoard()` plus `eventToast` notifications — see [TUI Board Path](#tui-board-path)). Every log reader sees the same lines in the same order.
- **Cross-project tail:** `mergedTail` (`packages/surface/src/events/merged.ts`) follows every registered workspace's log as one stream: one `fs.watch` per tasks dir plus one on the registry directory (a wake reads only the changed logs; a slow timer re-checks each log's last seq), events tagged `{ project, path, seq, type, … }`, a `{ key: seq }` resume cursor, late-registered workspaces joined, removed ones dropped, unreadable ones reported as skipped. The daemon serves it as `events.subscribe` without `root` (wire format in the rpc doc, "Cross-project event stream").
- **Queries and cursors:** `parseEventQuery` / `matchesEvent` implement the spec watch grammar (`task=`, `status=`, `owner=`, `type=`, `actor=`, `mine`; comma = AND, `|` = alternatives). Per-subscriber cursors live in `.tasks/cursors.json` as `{ version: 1, subscribers: { <name>: { <host>: <seq> } } }` (`readCursor` / `writeCursor` / `seedCursor`, `packages/surface/src/events/cursors.ts`), written atomically under the events lock.
- **Open:** single host for v1 (cursors are keyed by host so per-host sequences can merge later); log retention/trimming is not implemented.

### Web Path

1. `tk web` → `packages/cli/src/tk.ts` resolves the port (`--port` > `TK_WEB_PORT` > workspace `webPort` > default) and the bind address (`--host` > `TK_WEB_HOST` > workspace `webHost` > `127.0.0.1`), probes for a live instance, and repoints it at the resolved workspace over the daemon (`web.start`); a fresh daemon bootstraps and hosts the server when none answers. While the daemon hosts the web server it does not idle out (the page would die with it); `web.stop`, or the server stopping itself via `/api/stop`, re-arms the idle exit.
2. `startWebServer()` (`packages/web/src/server.ts`) serves the new app, the legacy page `app.html` and a JSON API built on the same `TasksSurface`. **Page layout (W15):** `/` and its client routes (`/p/<key>/…`, `/inbox`) serve the built `@tasks/web-app` (`index.html` for every route; hashed files under `/_app/`, cacheable forever); the hand-written page moved under `/legacy/` (`/legacy/`, `/legacy/list|board|graph|insights|review`, `/legacy/tasks/:id[/diff|/file]`) with its APIs, `/events` and `/assets/review-island.js` unchanged. The page URLs `tk` printed before the move still resolve: they redirect (303, query kept) to the new app, or to the same path under `/legacy/` while it is not built, and a link carrying `?ws=<path>` settles that workspace as below, then lands on the same redirect target. The table is `pageRedirect` in `server.ts` (Review moved into the new app, tk task tasks-icrt): with the app built, `/tasks/<id>[/diff|/file]` (with or without `ws`/`review=`, trailing slash tolerated) go to `/p/<key>/tasks/<id>[/diff|/file]` and `/review` to `/p/<key>/review`, query kept, where `<key>` is the workspace the link names (`ws`, `<key>:<id>`) or else the served workspace's own key; `/` goes to `/p/<key>` with `ws`; `/list|board|graph|insights` go to `/p/<key>/list|board|graph|insights` (List, Board, Graph and Insights moved into the new app, tk task tasks-9xvs; query kept, same key rule), `/legacy/…` is never redirected, and with the app unbuilt every row falls back to the same path under `/legacy/`. `/p/<key>/review` is the new app's review entry (it replaces itself with the first reviewable task's diff page). Where the files live: a release binary embeds everything `tk web` serves from disk — the built new app, `app.html` and a prebuilt review-island bundle (`packages/web/src/app-assets.ts`: `embeddedApp` and `embeddedLegacy`, generated by `bun run --filter @tasks/web-app embed` after `build`, which also runs `bun build` on the island; `build-binaries.yml` runs it before `bun build --compile`), so both `/` and `/legacy/` work in a compiled binary. Running from source reads `packages/web-app/dist` and `app.html` from disk and builds the island per request (`--dev` live reload keeps working). When neither exists `/` serves the legacy page and the other new-app routes redirect to `/legacy/`. **Project addressing (W10):** `/api/rpc` takes an optional `x-tk-project` key header resolved through the registry below (see [RPC API](#web-http-endpoints)); no header means the active workspace. `x-tk-project: *` dispatches without a root (a fan-out verb answers with the envelope over every registered project: the Inbox). **Live channel (W11):** `GET /ws` pushes each opened project's event-log tail as `{project, seq, type, …}`; a project other than the active one is opened lazily (rpc call or a `watch` message) and tailed for the server's life; from the first socket on, the cross-project stream (`mergedTail`) adds the events of every other registered project in the same shape. One shared interface: a later `tk web` from any workspace repoints the live instance via `POST /api/open` instead of starting a rival server. A shell route opened with `?ws=<workspace>` (every web link tk prints carries it — `webLink` in `@tasks/domain`) is settled server-side before the shell loads (`workspaceLink` in `server.ts`): the path is validated like `/api/open` (`discoverWorkspace`), a non-workspace gets a `400` HTML page, a user-started navigation (`Sec-Fetch-Site: none | same-origin`) repoints through `open()` and is redirected (`303`) to the same URL without `ws`, and any other navigation gets a confirmation page that changes nothing until clicked (see *Web links carry the workspace* in the overview).
   Review: `GET /tasks/:id` serves the shell (so do `/`, `/list`, `/board`, `/graph`, `/insights` and `/review` — the views' own URLs, `?task=<id>` opening the task modal over any of them — the client router in `app.html` owns all of it) and lands on the task view with `◧ open diff` as the primary action: the center column reads title → `worktree <path>` / `<branch> → <base>` chips → `◧ open diff` → description → the main column's tabs `EVIDENCE | DIFF | COMMENTS` (`?tab=`, Evidence by default; Evidence shows one large image and a strip from the taskview payload's `evidence[]`, Diff mounts the review island with `embedded: true` — the same module as `/tasks/:id/diff` — and Comments lists the one thread store with `→ location`) → `✓ approve` / `✕ reject` (the existing `POST /api/issue/:id {status}` → `issue.update`) → doors, with `?review=<id>,…` applied as the review filter on the `TASKS` column, and a tabbed rail (`SESSIONS · CHANGES · WORKSPC · MINIMAP`, CHANGES by default) holds the agent runs, the live changes tree, the worktree facts and the per-hunk minimap. All of it comes from one payload, `GET /api/review/:id/taskview` → `{ stats, changes, minimap, artifacts, sessions, workspace: { branch, base, worktree, worktreeLabel, host, dirty, pr }, comments: { counts, rows } }`, derived server-side through `@tasks/review/taskview` from the same working-tree patch as `/api/review/:id`, `surface.taskSessions` and `gitDirtyCount` (`pr` is `readPrRecord(metadata)` — the validated `{number, url, state}` mirror, http(s) url only — or null; the WORKSPC `commit` / `open pr` buttons post to `POST /api/review/:id/commit {message}` → `commitWorktree` and `POST /api/review/:id/pr` → `prCreate`, HTTP routes beside `PUT /api/review/:id/file` (each also a verb: `workspace.commit`, `workspace.pr`), with errors as `400 {error: {kind: "runtime", message}}`; `worktree` stays absolute; `worktreeLabel` from `worktreeLabel(root, worktree)` in `packages/review/src/data.ts` is the chip text — repo-relative under the workspace root like the TUI `displayPath`, else the `.worktrees/<name>` tail, else the absolute path); the left `TASKS` column (`<nav class="ttasks">`, before `.tmain`) is rendered client-side from the board issues and switches tasks through the router (`navigate(taskUrl(id))`); the page refetches it on `review` SSE frames for the task on screen and when the record's `updatedAt` moves, never on a timer. A ready-to-review task offers no start-work (the palette shows `open diff <id>` instead), and at ≤ 860px the rail stacks below the main column while the worktree path chip stays (the branch chip hides); `◧ open diff`, a CHANGES file row, clicking the already-selected CHANGES tab, or a MINIMAP bar opens the diff modal over the task view (URL unchanged; the island mounted with `mode: "modal"`, a bar passing `initialHunk` to scroll to its hunk): one file with `<id> / <path>`, its status and `+a −d`, line and `＋ comment on this file` comments into the same thread store, `⤢ full view` → `/tasks/:id/diff?file=<path>`, and `Esc` / `esc close` back to the task as it was (board refreshes do not re-render the task view while the modal is open); `/tasks/:id/file` is the artifact view (island `mode: "file"`), with a `CODE` / `DOC` / `EVIDENCE` mode tag, `N open · K ✓` and a comments panel over the same thread store (`POST /api/review/:id/threads` with `{filePath, line?, endLine?, side}` or `{evidenceId}`): `?path=<code file>` is `CODE` — the worktree file rendered in full through `@pierre/diffs` `File` with line and whole-file comments; `?path=<doc>.md` is `DOC` — the island fetches `GET /api/review/:id/file?path=<doc>&render=doc`, which adds `blocks: [{ line, endLine, html }]` after the guarded read (`renderDocBlocks` in `packages/review/src/data.ts`: `docBlocks` ranges rendered by `Bun.markdown.html` with `noHtmlBlocks`/`noHtmlSpans`, then every `href`/`src` outside `http(s):` / `mailto:` / `#` / relative paths is removed after entity decoding — the island's only raw-HTML sink), and each block's `＋` gutter posts a `line`–`endLine` range comment; `?evidence=<ev id>` is `EVIDENCE` — the image (name/mime from `/api/review/:id` `evidence`, `evidence not found: <id>` otherwise) with its cards and a composer posting `{ evidenceId, body }`. It is reached from the diff view's `view file`, from file-located comments in the task view, and from every ARTIFACTS row (file rows → `?path=`, evidence rows → `?evidence=`; the thumbnail still opens the image viewer); `/tasks/:id/diff` deep-links the diff view (`?file=<path>` preselects a file) and heads with the breadcrumb `tasks › <id> › review` (island `onList` / `onBack`; the crumbs are real `/list` and `/tasks/:id` links); the diff follows the app theme (`<html data-theme>`), not the OS color scheme; the full diff view lists the task's blob evidence under `EVIDENCE` (`name · 💬 N`) and renders each one after the file diff as an inline `<img>` block (`/api/issue/:id/blob/:ref`) with its comment cards and a `comment on the evidence…` composer that posts `{ evidenceId, body }`, stored at location `evidence:<id>`; `GET /api/review/:id` returns the branch-scoped payload (plus `evidence: [{ id, name, mime }]`) — live from the branch, or, once the branch is pruned, from the changeset snapshot frozen at close (patch re-derived from the frozen head SHA).
   Live diff: a server watcher on each task's worktree and on the repo's branch refs pushes `event: review` `{id, reason: "worktree"|"branch"}` over `GET /events`, and the mounted review island re-fetches `/api/review/:id` (no page reload, no client polling); the live patch is the worktree's working tree vs the pinned base plus untracked, non-ignored files as new-file diffs, with the same index-untouched contract and 200-file / 1 MiB caps as the TUI review source (both come from `gitDiffPatch`). Unnamed `data: reload` frames remain for dev shell edits and workspace repoints.
   Editing: the diff edits in place — `edit` on a changed file rebuilds its diff from the full base and worktree contents and attaches the `@pierre/diffs` editor; `save` (or ⌘S / Ctrl+S) writes the file. `GET /api/review/:id/file?path=<p>` reads the worktree file and `&side=base` reads the exact blob at the pinned base through `@tasks/git` `gitShowFile` (`git cat-file blob`, untrimmed; 404 when the file is absent at base). `PUT /api/review/:id/file?path=<p> {contents}` writes the worktree file — path-guarded (`escape` → 400) and refused with `no_worktree` (400) when the task has no `tk work` worktree, so a web edit never touches the main checkout. The write is picked up by the worktree watcher and pushed as `event: review`; while the editor holds unsaved changes the island defers that refresh until save or discard. The diff view also offers `＋ comment on file` for file-level threads beside line comments.
   Review comments: one store per task (`metadata.reviewThreads`); each comment carries its location as data (`file`, `line`/`endLine`, or an evidence target `evidence:<id>`) and a status `open | sent | resolved | dismissed`. `GET /api/review/:id/threads` returns threads plus `counts` (`N open · K ✓`) and `allResolved`; `POST .../threads/:tid/status {status}` resolves, dismisses, or reopens; `POST /api/review/:id/comments/send` is the explicit batched send (open → sent, returned as `{location, author, body}` cards). Every transition is appended to `metadata.reviewCommentLog` and surfaces as a `task.comment` watch event. Lifecycle rules live in `@tasks/surface` `review-comments.ts` (transitions, batched send, log → `task.comment`), and the views' control/header rules in `@tasks/review/lifecycle` (type-only, shared by the TUI and the web bundle — the island's per-card `✓ done` / `✕ remove` / `↺ reopen` buttons post to `.../threads/:tid/status`, its header reads `counts` / `allResolved`, and `send to agent (N)` posts `.../comments/send`); the `@tasks/review` task-store adapter delegates to the surface rules.
3. Dev mode (`--dev`) keeps a foreground child and adds SSE live-reload of the shell.

**Web routes** (`packages/web/src/server.ts`; review routes resolve against the served workspace). Every review route below except blobs also exists as a verb on `/api/rpc` (`review.get`, `review.taskview`, `review.file.read|write`, `review.thread.*`, `review.send`, `workspace.commit|pr`; see the RPC API): the routes are the legacy page's skin over `reviewOps` (`@tasks/review/data`, moved out of `packages/web/src/review.ts`, which re-exports it), and go away with the legacy page.

| Route | Purpose |
|---|---|
| `GET /`, `/inbox`, `/p/<key>[/…]` (`/list`, `/board`, `/graph`, `/insights`, task view, `/diff`, `/file`, `/review`), `/_app/*` | the new app (static build; SPA fallback to `index.html`) |
| `GET /ws` | WebSocket: task events and `review` frames (`{project, type: "review", id, reason}`) tagged with their project key, see [RPC API](#web-http-endpoints) |
| `GET /legacy/…` (the rows below, under that prefix); the un-prefixed forms redirect there | |
| `GET /`, `GET /tasks/:id`, `/tasks/:id/diff[?file=<path>]`, `/tasks/:id/file?path=<p>\|?evidence=<id>` | SPA shell: board, task view, full diff view, artifact view; `&ws=<workspace>` on any of them repoints first (guarded; `303` without `ws`, `400` page for a non-workspace, confirmation page for a cross-site navigation) |
| `GET /events` | SSE: `event: task` per log line, `event: review` on worktree/branch change, `data: reload` (dev, repoint) |
| `POST /api/rpc`, `GET /api/events?after=&kinds=` | RPC dispatcher and paged event-log reads — see [RPC API](#web-http-endpoints) |
| `GET /api/board`, `GET /api/status`, `POST /api/open`, `POST /api/stop` | board payload, instance status, repoint to a workspace, stop |
| `POST /api/issue`, `POST /api/issue/:id[/comment\|/claim\|/archive\|/unarchive\|/sprint-add\|/sprint-remove\|/detach-blob]`, `POST /api/sprint/start\|close` | board mutations (all through the verb table) |
| `GET /api/issue/:id/blob/:ref` | evidence bytes with the stored mime, plus `BLOB_SECURITY_HEADERS` (`Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` and `X-Content-Type-Options: nosniff`): the UI shows image evidence — SVG included — only through `<img>`, where script never runs, and the headers keep an SVG/HTML blob inert when its URL is opened directly |
| `GET /api/review/:id` | branch-scoped review payload (patch, files, evidence) — live, or from the frozen snapshot |
| `GET /api/review/:id/taskview` | the task view's one payload (changes, minimap, artifacts, sessions, workspace, comments) |
| `GET\|PUT /api/review/:id/file?path=<p>[&side=base][&render=doc]` | read a worktree / base file (DOC blocks with `render=doc`); write a worktree file |
| `GET\|POST /api/review/:id/threads`, `POST …/threads/:tid` (reply), `POST …/threads/:tid/status`, `PUT …/threads/:tid/:commentId` (edit) | review comment threads and their lifecycle |
| `POST /api/review/:id/comments/send` | the explicit batched send (`{ ids? }`) |
| `POST /api/review/:id/commit`, `POST /api/review/:id/pr` | WORKSPC `commit` (`{ message }`) and `open pr` (`tk pr create`) |

**Request guard** (`packages/web/src/guard.ts`, `guardRequest`): the server has no login and any web page can make the user's browser send requests to localhost, so one guard runs before every route. A refusal is always `403 {"error":{"kind":"forbidden","message":…}}`.

| Rule | Applies to | Stops |
|---|---|---|
| `Host` names `localhost`, `127.0.0.1` or `[::1]` — or the `--host` address, when the server was bound to one; a port in it must be the server's own (a bare name is accepted — lune's HTTP client, which the Luau client runs on, sends no port) | every request | DNS rebinding — an attacker's domain pointed at 127.0.0.1 still sends its own name as `Host` |
| `Content-Type` is `application/json` | every method except `GET`/`HEAD` | cross-site forms, `fetch` no-cors and `sendBeacon`, which can only send `text/plain`, urlencoded or multipart without a CORS preflight; JSON forces a preflight, which the server refuses (`OPTIONS` gets the same 403, and no response carries `Access-Control-Allow-*`) |
| `Sec-Fetch-Site`, when sent, is `same-origin` or `none` | every method except `GET`/`HEAD` | requests a browser labels `cross-site` or `same-site` (another localhost port) |
| `Origin`, when sent, is `http://<Host>` | every method except `GET`/`HEAD` | cross-origin requests from browsers that send no fetch metadata; `Origin: null` (sandboxed frames) |

Clients outside a browser — `tk web` repointing a live instance, `tk web stop`, curl, scripts — send neither `Sec-Fetch-Site` nor `Origin` and pass on the JSON content type alone. That is safe because page script cannot remove `Origin` from a cross-origin `POST` and cannot send a JSON content type cross-origin without the preflight. Every `POST`/`PUT` therefore needs `content-type: application/json`, including the body-less ones (`POST /api/stop`, `POST /api/sprint/close`). `GET`s are only Host-checked: without CORS headers another origin can trigger a read but never see the answer, and the one `GET` that changes state (`?ws=`) has its own rule above. The guard does not authenticate anyone: the `Host` header is whatever the client sends, so it is the bind address, not the guard, that keeps other machines out (see Concerns → Security Considerations).

**Bind address** (`resolveWebHost`, `webUrl`, `webBindWarning` in `packages/surface/src/runtime.ts`; `hostAllowlist` in `packages/web/src/guard.ts`): `startWebServer` passes `hostname` to `Bun.serve`, `127.0.0.1` unless told otherwise, so by default no other machine can connect at all. The address is resolved like the port — `--host`, then `TK_WEB_HOST`, then config `webHost` — by `tk web` (which hands it to the daemon in `web.start`) and by the foreground entry `packages/web/src/main.ts` (`--dev`).

| Bind | Listens on | `Host` names accepted | URL printed, opened and recorded |
|---|---|---|---|
| default (`127.0.0.1`; `--host localhost` is the same) | IPv4 loopback only — `[::1]` is not served | `localhost`, `127.0.0.1`, `[::1]` | `http://localhost:<port>` |
| `--host ::1` | IPv6 loopback only | the same three | `http://[::1]:<port>` |
| `--host <address or name>` | that address only (loopback is not served) | the loopback names plus that one name | `http://<address>:<port>` |
| `--host 0.0.0.0` / `::` | every interface | the loopback names plus this machine's interface addresses (re-read when a name misses, at most once a second); not a DNS name for the machine — bind the name to serve it | `http://localhost:<port>` |

The allowlist grows only by what the bind adds, so a rebinding attacker's domain is refused under every bind. A bind that is not loopback prints one warning line on stderr (`tk web: listening on … — tk web has no login …`), from the foreground entry and from `tk web` when the daemon starts the server. The bound address is part of `GET /api/status` (`host`), the `web` row in `.tasks/runtime.json` (`host`, and `url` built from it), `web.start` / `web.status` and `tk daemon status` (`bound to …`). A running server keeps its bind: `tk web --host X` against a live instance repoints it and says it is bound elsewhere, and a status with no `host` is a server from an older tk that still listens on every interface. tk's own probes (`webProbeUrl`) dial an IP literal — `127.0.0.1`, or the bound address — never `localhost`. A `--host` that is not an address of this machine fails with `cannot listen on <host> port <n>` instead of the busy-port message (Bun reports both as `EADDRINUSE`).

**State Management:**
- Server-side state lives entirely in the storage backend; the process holds no entity caches beyond one open `SurfaceStore`.
- TUI state: single React `App` component owns all `useState` (board, view, selection, modal, composer, toast) and exposes it via `AppContext`/`useApp()` (`packages/tui/src/app/context.ts`); no external state library, no panel touches the store directly.
- Refresh model: full-page refetch + pure derived model (`buildBoard`), never incremental patches in the TUI.

## Key Abstractions

**`Result<T, E>`:**
- Purpose: uniform ok/err return; all surface and adapter fallible paths return it instead of throwing across API boundaries.
- Examples: `packages/application/src/result.ts`, used by `packages/surface/src/operations/*.ts`.
- Pattern: `ok(value)` / `err(error)`; `err` carries typed `SurfaceError` kinds (`validation` | `conflict` | `lifecycle` | `not_found` | `repository` | `runtime`).

**`IssueUnitOfWork` / `StorageAdapter`:**
- Purpose: one transactional persistence port every backend implements.
- Examples: `packages/application/src/ports/issue-repository.ts`, `packages/application/src/ports/transaction-manager.ts`; adapter union `StorageAdapter = UnitOfWork & MigrationPort` at `packages/workspace/src/storage.ts:7`.

**Zod-branded IDs:**
- Purpose: type-safe human-readable ids (`tk-abc123`) with brand marks, never DB UUIDs.
- Examples: `IssueIdSchema`, `SprintIdSchema`, `AgentIdSchema` in `packages/domain/src/issue.ts:1-10`.
- Pattern: `z.string().regex(...).brand<'IssueId'>()` plus `issueId(value)` parse helpers.

**Beads wire codecs:**
- Purpose: bidirectional mapping between internal entities and beads JSONL envelopes, preserving unknown fields.
- Examples: `issueFromBdWire`/`issueToBdWire`, `sprintFromBdWire`/`sprintToBdWire`, `agentFromBdWire`/`agentToBdWire`, `runFromBdWire`/`runToBdWire` (`packages/domain/src/issue.ts`).

**`TasksSurface` facade:**
- Purpose: the complete typed API (~50 methods: create/show/list/ready/blocked/search/query/stale/orphans/children/epic/update/status/defer/claim/assign/priority/label*/note/duplicate/supersede/closeMany/rename/delete/dep*/sprint*/attach/detach).
- Examples: `packages/surface/src/surface.ts:68-112`; operation implementations in `packages/surface/src/operations/`.
- Task-view reads with no RPC verb (called in-process by the TUI and web server): `taskSessions(id)` — the SESSIONS rail rows `{ id, state, label, updatedAt }`, newest first, from stored runs plus the `tk finish` session record (`packages/surface/src/operations/sessions.ts`); `gitDirtyCount(cwd)` in `@tasks/git` gives the WORKSPC tab's dirty-entry count. WORKSPC actions, also no RPC verb: `commitWorktree(deps {cwd, transact, runner?}, id, message)` (`packages/surface/src/operations/commit.ts`) normalises the message (controls stripped, trimmed, capped at 4000 chars), checks the recorded worktree (exists, is not the main checkout, is on `issue.branch`), runs `gitCommitTracked(worktree, message)` in `@tasks/git` (`git commit --all --message=<msg>` as one argv token; never `--no-verify`, `--amend`, `--allow-empty` or a push) outside the DB transaction, then restamps `metadata.report` in one short transaction; `storeTransact(store)` (`operations/pr.ts`) adapts `SurfaceStore.transact` to the throwing `transact` dep that `commitWorktree` and `prCreate` take, so the web routes and the TUI `C` / `P` keys build `{cwd: store.root, transact: storeTransact(store)}`.

**Checksummed migrations:**
- Purpose: adapters declare immutable `MigrationStep`s (id, order, sha256 checksum of SQL); SQL runs only inside the adapter's migration transaction.
- Examples: `packages/application/src/ports/composition-root.ts` (`MigrationPort`), `packages/sqlite/src/index.ts:32` (`001-initial`).

## Entry Points

**`tk` CLI:**
- Location: `packages/cli/src/tk.ts` (bin `tk`; also exported as `tasks/cli` from root `package.json`).
- Triggers: terminal invocation; `bun run tk` script.
- Responsibilities: arg parsing (`packages/cli/src/args.ts`), command dispatch into the surface, presentation (`presentation.ts`), hooks, update checks (`update.ts`).

**`tk-tui` TUI:**
- Location: `packages/tui/src/main.tsx` (bin `tk-tui`).
- Triggers: terminal invocation; `bun run tk:tui`.
- Responsibilities: renderer lifecycle (`createCliRenderer` alternate-screen), global quit keys, store lifetime, mounting `<App>`.

**`tk web` web UI:**
- Location: `packages/web/src/main.ts` → `packages/web/src/server.ts`.
- Triggers: `tk web` CLI subcommand; flags `--dev`, `--open`, `--port`, `--daemon`.
- Responsibilities: HTTP server, JSON API, one shared instance (repoint via `POST /api/open`, workspace picker in the shell), optional daemonization.

**pi/omp extension:**
- Location: `packages/pi-extention/src/index.ts` (referenced by root `package.json` `pi.extensions` and `omp.extensions`).
- Triggers: host agent startup (pi or omp).
- Responsibilities: register the `tasks` mega-tool (typebox schemas), `tasks_ready`, `tasks_wait`, watch start/stop/status tools, `/tasks` command, above-editor watch widget; start the session inbox on `session_start`.

## Architectural Constraints

- **Bun-first runtime:** root `package.json` `exports` map uses the `bun` condition to resolve TS sources directly (`./packages/domain/src/index.ts`) while `types`/`default` point at `dist/`; `packageManager: bun@1.3.14`. Node compatibility exists only where adapters swap drivers (`packages/sqlite/src/index.ts:1-16` picks `node:sqlite` under node hosts).
- **Backend selection is config-file-only:** no runtime `--backend` flag; `.tasks/config.json` is the single authority (`packages/workspace/src/config.ts:4-9`). Postgres URLs come from env vars (`urlEnv`, default `TASKS_DATABASE_URL`) and are redacted in all display paths (`packages/workspace/src/storage.ts:19-27`).
- **Strict TypeScript everywhere:** `verbatimModuleSyntax`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`-era strict flags, composite project references (`tsconfig.json`). All intra-package imports use `.js` extensions; the exception is `packages/pi-extention/src/` which imports `.ts` paths (host-rewritten by pi/omp loaders).
- **Transaction scope:** every mutating surface operation runs inside `adapter.withinTransaction`; cross-backend transactions do not exist.
- **Ordering:** watch events carry the event log's `seq` (`.tasks/events.jsonl`); readers never diff the board (`packages/surface/src/watch/core.ts`).
- **Package boundary rule:** `domain` and `application` must never import from adapters, `surface`, or frontends. Frontends must never import adapters — everything goes through `@tasks/surface`.

## Anti-Patterns

### Giant dispatch file in the CLI

**What happens:** All ~1770 lines of command parsing, validation, and dispatch live in `packages/cli/src/tk.ts`; formatters in `packages/cli/src/presentation.ts` (~910 lines).
**Why it's wrong:** Every new subcommand grows the same file; merge conflicts and regression risk concentrate on the hottest file in the repo.
**Do this instead:** When adding a command, keep the `tk.ts` switch arm minimal (parse args → call one surface method → call one presentation formatter) and push any logic into `args.ts`/`presentation.ts` or the surface operations — follow the existing split rather than inlining logic in `tk.ts`.

### Declared-but-unimplemented use-case interfaces

**What happens:** `packages/application/src/use-cases/issue-use-cases.ts` defines `CreateIssueUseCase`, `ChangeIssueStatusUseCase`, etc., but no class implements them; `packages/surface/src/operations/` implements the same operations directly against `IssueUnitOfWork`.
**Why it's wrong:** Two competing abstractions for the same operations; new contributors may waste time wiring the use-case layer or duplicating it.
**Do this instead:** Treat `TasksSurface` operations (`packages/surface/src/operations/`) as the canonical implementation path; do not build use-case implementations unless intentionally reviving that layer repo-wide.

### String-based error classification

**What happens:** `SurfaceStoreImpl.transact()` catches any thrown error and converts it to a `SurfaceError` kind by matching substrings of the error message (`packages/surface/src/store.ts:38-64` + `classifyMessage` in `packages/surface/src/errors.ts`).
**Why it's wrong:** Message text is unstable API; a reworded adapter error silently degrades to the wrong error kind.
**Do this instead:** Prefer typed errors from adapters (the `Result`/error vocabulary in `packages/application/src/result.ts`) and only fall back to message matching for legacy adapter throws.

### Build artifacts interleaved with sources

**What happens:** `packages/application/src/` (and other packages) contain generated `index.js`, `index.js.map`, `index.d.ts` next to `index.ts` — `tsc` emits into both `src/`-adjacent and `dist/` locations.
**Why it's wrong:** Easy to edit a generated file by mistake; `.d.ts` files are not covered by `.gitignore` patterns (`**/dist/`, `*.js`, `*.js.map` in `.gitignore`), so stale `.d.ts` can get committed.
**Do this instead:** Always edit `.ts` sources; if a `.d.ts` in `src/` looks stale, regenerate via `bun run build` rather than hand-editing.

## Error Handling

**Strategy:** Fallible operations return `Result` values; exceptions are contained at two boundaries — inside adapter transactions (converted by `transact()`) and at entry points (CLI `fail()`, TUI toast + stale flag, web JSON error envelope).

**Patterns:**
- Typed error unions: `SurfaceError` kinds in `packages/surface/src/errors.ts`; `appErrorMessage()` renders user-facing text.
- Validation happens at the domain boundary: zod schemas (`packages/domain/src/issue.ts`) throw `ValidationError` before persistence.
- Status transitions go through `StatusTransitionPolicy` (`packages/domain/src/issue.ts`) yielding `StatusTransitionResult`, so lifecycle violations are domain errors, not adapter ones.
- TUI resilience: the event-log tail retries transient read failures on its next wake (`tailEvents`), and a consumer error never stops it (`packages/tui/src/store.ts`); `refresh()` failures set `stale` + toast (`packages/tui/src/app/App.tsx`).

## Cross-Cutting Concerns

**Logging:** No structured logging framework; adapters and surface are silent on success, CLI/TUI present outcomes via `presentation.ts` / toasts. Watch telemetry goes through the runtime registry (`packages/surface/src/runtime.ts`, `heartbeatRuntime`).

**Validation:** Zod at the domain edge (`IssueSchema`, `WorkspaceConfigSchema`, `StorageConfigSchema`); unknown wire fields preserved (`wire_unknown_json`) rather than rejected.

**Authentication:** None for local use by design — single-user local-first tool. Postgres/S3 credentials come from env vars / AWS credential chain and are redacted in outputs; secrets are never written to `.tasks/config.json` (use `urlEnv`, `packages/workspace/src/config.ts:24-38`).

**Actor identity:** `process.env.USER ?? 'unknown'` recorded on audits and claims (`packages/surface/src/store.ts:80`).

---

*Architecture analysis: 2026-11-12*

## Workspace registry

Everything else tk writes lives inside a workspace's `.tasks/`. The one exception is the machine-level registry (`packages/surface/src/registry.ts`): a JSON list of every workspace root a tk process has resolved, so cross-project views can enumerate workspaces.

- **Location:** `$TK_STATE_DIR/workspaces.json`, else `$XDG_STATE_HOME/tk/workspaces.json`, else `~/.local/state/tk/workspaces.json`. Tests set `TK_STATE_DIR` (the repo's `bunfig.toml` preload does) so they never touch the real home folder.
- **Entry:** `{ key, path, lastSeen }`. `key` is `<folder-name>-<6 hex of sha256(absolute root)>` — stable across runs, distinct for same-named folders.
- **API (`@tasks/surface`):** `recordWorkspace(root)`, `listWorkspaces()` (most recently seen first), `pruneWorkspaces()` (drops entries whose folder has no `.tasks/`), `workspaceKey(root)`, `registryPath()`.
- **Recording** happens wherever a root is resolved: the CLI (every command run inside a workspace), `tk-tui`, `tk-web`, and the daemon when it opens a workspace surface. It is best-effort: any failure (read-only home, lock timeout) returns `false` and never fails the command.
- **What is recorded:** a task worktree (a linked git worktree sharing the primary `.tasks/`) registers the *primary* workspace root, resolved through the git common dir, never its own `.worktrees/<id>` path. Roots under the OS temp dir (symlinks resolved, so `/var` and `/private/var` match) are skipped unless `TK_STATE_DIR` is set explicitly, so scratch workspaces never reach the real registry.
- **Writes** take a `mkdir` lock (`workspaces.lock`, stolen after 10 s), then write a temp file and `rename` it over `workspaces.json`, so concurrent tk processes neither lose entries nor expose a partial file.
- **Daemon fan-out:** the daemon reads this registry to answer rootless list/read RPCs across every registered workspace (`dispatchRpc`'s `workspaces` option, `packages/rpc/src/dispatch.ts`; wiring in `packages/daemon/src/server.ts`), and `workspaces.list` returns it over RPC. See [Cross-workspace fan-out](/rpc/#cross-workspace-fan-out).
- **CLI:** `tk workspaces` lists key, path and last seen; `--json` emits `{ workspaces: [{ key, path, last_seen }], pruned }`; `--prune` first removes entries whose folder no longer has `.tasks/`.

### Qualified task ids

Task ids are unique only inside one workspace, so a task anywhere on the machine is named `<key>:<id>` (`packages/surface/src/qualified.ts`; `key` from the registry above, e.g. `tasks-1a2b3c:tasks-c2g8`). Plain ids keep meaning "this workspace".

- **API (`@tasks/surface`):** `parseQualifiedId`, `formatQualifiedId`, `resolveWorkspaceKey(key)` (exact key, else a unique folder-name or key prefix such as `tasks`; unknown or ambiguous keys throw `QualifiedIdError` with the candidates), `tryResolveQualified(text)` (the lenient CLI form: text whose qualifier is not a registered workspace is treated as plain text, except a full `<folder>-<6hex>` key, which must resolve).
- **CLI:** every command taking task ids accepts `<key>:<id>` in any id position and runs against that workspace whatever the cwd or `-C` (`tk show tasks:tk-1`). All qualified ids in one command must share a workspace, otherwise the command refuses. `create`, `q`, `init`, `help`, `migrate`, `workspaces`, `rename-prefix`, `setup`, `update` and the text after the id in `note`/`comment` are never rewritten. Flag values (`--parent`, `--of`, `--with`) stay plain ids of the command's workspace.
- **Web:** `/p/<key>/tasks/<id>[/diff|/file]` and `/p/<key>/review` are the new app's Review screens (served as-is, never redirected; the project key in the address is the workspace, so no `?ws=` is needed; unbuilt, they fall back to that workspace's legacy page). The old forms `/tasks/<id>[/diff|/file]` and `/review`, with or without `?ws=`, redirect to them through `pageRedirect`. `/tasks/<key>:<id>[/diff|/file]` and `review=<key>:<id>,…` settle the workspace exactly like a `?ws=` link (same `Sec-Fetch-Site` guard and confirmation page) and redirect to `/p/<key>/…`; `review` entries for that workspace become plain ids and entries naming another project stay qualified, because the new app reviews a bundle across projects (unbuilt, or under `/legacy/`, they are dropped, since the old page shows one workspace). Keys resolve through `resolveWorkspaceKey` everywhere (exact key or unique prefix), including the `x-tk-project` header on `/api/rpc`; an unknown or ambiguous key answers 400 on pages and `404 project_unknown` on `/api/rpc`. The links `tk finish`, `tk review` and `tk changes` print stay `/tasks/<id>[?review=…]&ws=<root>` (`webLink` in `@tasks/domain`), so they work on old and new servers alike.
- **RPC:** unchanged. Callers resolve the key to a root and send it as `root`.

### Merging fan-out lists

A rootless list verb returns results grouped per workspace (`{ workspaces: [{ key, path, value }], skipped }`, see rpc.md "Cross-workspace fan-out"). Screens never merge these themselves: `mergeFanoutLists(result, compare?)` in `@tasks/surface` (`packages/surface/src/fanout.ts`, pure, no I/O) flattens the array-valued list verbs (`issue.list`, `issue.ready`, `issue.blocked`, `issue.search`, `issue.query`, `issue.stale`, `issue.orphans`, `views.all`) into `{ items, skipped }`. Each item keeps its fields and gains `project: { key, path }` and `qualifiedId` (`<key>:<id>`). The sort is stable, most recently updated first by default (`byUpdatedDesc`; items without `updatedAt` last); pass a comparator to override. `skipped` passes through untouched. The envelope types (`FanoutEnvelope<T>`, `FanoutEntry`, `FanoutSkipped`) live in `@tasks/surface` because `@tasks/rpc` depends on it; `@tasks/rpc`'s `FanoutResult`, `FanoutEntry` and `FanoutSkip` are aliases of them (one definition).

### All-projects CLI and cross-project review

`packages/cli/src/all-projects.ts` is the CLI's thin client for the daemon's fan-out. `tk list|ready|search|blocked --all-projects` (`-A`) calls the rootless verb (`issue.list|ready|search|blocked`) on a rootless daemon client (`connectRootless`: the running daemon, else one spawned), passes the result to `mergeFanoutLists`, revives the JSON issues (dates are ISO strings on the wire) and prints rows by qualified id or, with `--json`, `{ items, skipped }` (items = issue wire plus `project`, `qualifiedId`). Skipped projects print one dim stderr line.

`tk review` plans its ids itself (`planReview` in `tk.ts`) instead of the one-workspace `applyQualifiedIds`: all ids in one project run as before with plain ids; ids spanning projects go to `runCrossReview`, which verifies each task through `views.all` (filtered by `workspaces`) and prints `crossProjectReviewLink` from `@tasks/domain`: `/p/<key>/tasks/<first>?review=<key>:<id>,…`, no `ws=`. `tk finish` builds its handoff line with `sessionHandoffAcrossProjects`: the current project is read in-process, other projects through the daemon if one is running (it never spawns one); `sessionReviewRefs` orders the session's `ready-to-review` tasks by `finished_at`, and `crossProjectHandoff` renders the qualified line only when they span more than one project. The old web page shows one project and drops other projects' `review` entries, so a cross-project bundle only fully works once Review moves to the new app (tasks-icrt).
