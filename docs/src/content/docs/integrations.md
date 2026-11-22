---
title: "Integrations"
order: 7
---
# External Integrations

**Analysis Date:** 2026-11-12

## APIs & External Services

### GitHub Releases API (self-update)
- Used for `tk update` / `tk update --latest`: lists releases, resolves stable vs rolling `nightly` channel, downloads the binary asset, verifies sha256 against the release's `checksums.txt`, then atomically swaps the executable.
  - Client: plain `fetch` with `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28` headers — `packages/cli/src/update.ts` (`RELEASES_API = https://api.github.com/repos/NSXBet/tasks/releases`).
  - Auth: unauthenticated (public repo).
  - Homebrew installs route around this: shells out to `brew upgrade nsxbet/tap/tasks` (legacy tap rejected with migration instructions).

### S3-compatible object storage (attachments)
- Blob backend for issue attachments; any S3-compatible endpoint explicitly supported (e.g. Cloudflare R2 `<account-id>.r2.cloudflarestorage.com`).
  - Client: `Bun.S3Client` (Bun built-in — no AWS SDK dependency). Implementation: `packages/s3/src/index.ts`.
  - Auth: explicit keys/endpoint/sessionToken via `.tasks/config.json` `attachments.s3`, OR shared-credentials profile via the **AWS CLI**: `aws configure get <key> --profile <p>` spawned synchronously (`Bun.spawnSync`). No env-var credentials in code.
  - Object prefix defaults to `tk-attachments` (`packages/s3/src/index.ts`).

### beads task tracker (migration source)
- One-time import from beads workspaces. The `bd` CLI is spawned (`Bun.spawn` with piped stdout/stderr) or its `issues.jsonl` is read directly from disk; output is converted to tk issues via wire converters in `packages/domain/src/issue.ts` (`issueFromBdWire`, `agentFromBdWire`, `runFromBdWire`).
  - Implementation: `packages/beads/src/export.ts` (`ProcessRunner` interface injected for testability); JSONL resolution + CLI fallback in `packages/beads/src/workspace.ts`; invoked from CLI via `resolveBeadsJsonl` in `packages/cli/src/tk.ts`.

### GitHub CLI (`gh`, PR sidecar)
- Used only by the explicit `tk pr create|sync|close|merge` verbs: `gh pr create --head <branch> --base <default> --title=… --body=…`, `gh pr list --head <branch> --state open --json number,url,state --limit 1`, `gh pr view <n|url> --json number,url,state`, `gh pr close <n>` and `gh pr merge <n> --merge|--squash|--rebase` (never `--admin`, never `--delete-branch`). No background or timed calls; `tk finish`, `tk changes` and `tk pr <id>` read the recorded mirror only. gh is the remote truth: tk records what `gh pr view` returns.
  - Implementation: `packages/surface/src/gh.ts` is the single gh module, over the `@tasks/git` `ProcessRunner` (argv arrays, never a shell). `TK_GH` overrides the binary (default `gh` on PATH).
  - Auth: run `gh auth login` once; tk uses gh's own login and never reads `GH_TOKEN`/`GITHUB_TOKEN`.
  - Errors: a missing binary (exit 127, or a `TK_GH` path that does not exist) prints `gh not found — install GitHub CLI (https://cli.github.com) or set TK_GH`; a non-zero exit prints `gh <subcommand> failed: <first stderr line>` (control characters stripped); an unparseable or invalid payload prints `gh returned an unexpected PR payload`. Nothing is written on failure.

### git CLI
- Used for task worktrees (`tk work`, `tk worktree`), changeset derivation, the merge predicate behind every prune, the web/TUI commit action, `tk pr create`'s push, and git hooks: `git worktree add/remove/list`, `branch`, `rev-parse`/`rev-list`/`symbolic-ref`, `merge-base`, `diff`/`log`, `cherry`, `cat-file`, `status`/`stash`, `commit`, `push`, `config` (get/set/unset), `check-ignore`, `ls-files`, `add`.
  - Implementation: all git access goes through `@tasks/git` (`packages/git`). `packages/git/src/runner.ts` is the single spawn module: the async `bunRunner` (Bun.spawn under Bun; falls back to `nodeRunner`/`child_process` under node, so workspace discovery works in the pi host) and the synchronous `spawnSyncRunner` used by git hooks. `commands.ts` (async) and `sync.ts` (hook-context sync) hold the enumerated git commands; `porcelain.ts` parses git output; `resolver.ts` decides worktree placement. Every command takes an injectable runner and passes argv arrays (never a shell).
  - Auth: inherited from ambient git credentials; tk never handles them.

### Homebrew
- Update/install channel when the binary lives under a `Cellar/` path. `brewFormulaFromExecPath` extracts the formula; `brewUpgradeCommand` builds `brew upgrade <formula>` — `packages/cli/src/update.ts`.

### Agent hosts (pi / omp)
- `tk` ships as an agent extension loaded by two hosts: pi (`@earendil-works/pi-coding-agent`, types imported as a virtual host-provided module — not an npm dep) and omp (Bun). Registered via `pi.extensions` / `omp.extensions` in root and `packages/pi-extention/package.json`.
  - Implementation: `packages/pi-extention/src/index.ts` exposes the full tk surface as typed LLM tools (schemas via `typebox`), plus a workspace watcher that notifies the live session (`packages/pi-extention/src/watch-manager.ts`) and a status widget (`packages/pi-extention/src/widget.ts`).
- **The extension reads the event log.** Everything below tails `.tasks/events.jsonl` in-process; no daemon is required. `TK_EVENTS=daemon` remains an optional transport for `tasks_watch_start` only (the daemon tails the same log). The extension never appends to the log; it only writes its own cursor in `.tasks/cursors.json`.
- **Inbox (automatic, no tool call)** — `packages/pi-extention/src/inbox.ts`. On `session_start` inside a tasks workspace the extension starts an inbox for the session. The session id is `TK_SESSION`, else `PI_SESSION_ID`, else `pi-<pid>`, and the inbox's cursor is `pi:<session>`.
  - Followed tasks: ids touched through the `tasks` tool (`id` / `ids`), `tasks_watch_start` `ids` and `tasks_wait` `ids`; tasks whose `metadata.worktree` contains the session cwd (also picked up from new `task.worktree` lines); tasks whose `metadata.agent_session` is the session id (also from new finish `task.status` lines).
  - Own-session filtering: a line whose envelope `session` equals the session id is never echoed back.
  - What arrives, as one `followUp` message per task (bursts coalesced per task within 250 ms), with the next command:

    | event | message |
    |---|---|
    | review batch sent (`task.comment`, `to: sent`) | `📝 <n> review comment(s) sent on <id>`, one line per card `[<cid>] <location> — <author>: <body>`, then `next: address them, then tk comments resolve <id> <cid>` |
    | plain comment from someone else | `💬 <author> on <id>: <body>` + `next: tk work <id>` |
    | status → `approved` | `✅ <id> approved — next: tk close <id>` |
    | status → `rejected` | `↩ <id> rejected — next: tk work <id>` |
    | PR change (`task.pr`, from another session) | `🔀 PR #<n> on <id> — <state> (<url>)`, plus `next: tk close <id>` when merged |

    PR and verdict messages end with the task's stat card line (`Changes · <id>  N commits · +A −D · F files  → <web>/tasks/<id>/diff?ws=<workspace> · tk review <id>`) from `TasksSurface.changes(id)` — the `resolveChanges` ladder, so a worktree out of reach shows the report/snapshot counts with the stale pill. A failed or empty card leaves the message unchanged; the drain brief stays card-free. Never a diff.

    Other review moves (resolve, dismiss, reopen) and other status moves stay silent. Every user-authored field has ANSI escapes and C0/C1 control characters stripped.
  - Session-start drain brief: when the session already has a cursor, the gap past it is drained and, if anything matched, one message headed `📬 while you were away` lists it (same formats), then the cursor sits at the log end. A first-ever session seeds its cursor at the log end and sends no brief (no full-history dump).
  - `TK_INBOX=off` disables the inbox.
  - Finishing is not a tool operation: an agent in pi/omp runs `tk finish <id> --session <sid>` in its shell, so the stat card and the handoff line (`done, tasks to review → [tk review <ids>](<web url>)`) reach it as that command's output, to be relayed unchanged.
- **`tasks_wait` tool** — blocks like `tk watch --until` through the shared `waitUntil` (@tasks/surface). Parameters: `query` (the `tk watch` grammar, e.g. `status=approved|rejected` or `type=task.comment`), optional `ids` (ANDed as `task=`), optional `timeoutMs` (default 30 min, max 2 h). It reads from the session cursor `pi:<session>` (seeded at the log end on first use, so history never matches) and returns `{"matched":true,"event":…}` or `{"matched":false,"timedOut":true}`; an invalid query returns an error result carrying the parser message. Many agents can wait at once, each on its own cursor; a status query on named tasks returns at once when a task is already in that status.
- **`tasks_watch_start`** tails the log for arbitrary kinds (`task.created`, `task.status`, `task.comment`, `task.owner`, `task.update`, `task.evidence`, `task.worktree`, `task.pr`, `task.report`, `task.deleted`, `run.changed`; legacy `issue.*` / `ready.changed` / `counts.changed` names are accepted as aliases) and posts one formatted line per event. `task.pr` posts `🔀 tasks: PR #<n> for <id> — <state> (<url>)`; `task.report` posts the stat card `📊 tasks: Changes · <id>  N commits · +A −D · F files  → <web>/tasks/<id>/diff · tk review <id>`, built from the event data alone (no git, no store read; the web base is resolved once at `session_start`).
- **`tasks` tool `changes` op** — `changes(id)` returns the counts-only `ChangesView` (`{id, source, stale, at, stat{commits,files,additions,deletions}, links{tui,web}}`, or null when no changes are recorded) via `TasksSurface.changes` — never a diff.

### Claude Code plugin (review wake)
- `plugins/claude/` is a Claude Code plugin whose hooks module (`hooks/register.ts`, logic in `hooks/deliver.ts`) brings review into the agent's session: when a reviewer sends review comments to the agent ("send to agent"), approves or rejects a task in the web UI or the TUI, or the person answers a question the agent asked on a task, that arrives in the Claude Code session that ran `tk finish <id> --session <sid>` as its next prompt, waking it if idle. The mechanism is Plannotator's Inbox reply wake (`apps/hook/hooks/mod/inbox.ts`), adapted. The repo root's `.claude-plugin/marketplace.json` lists it as plugin `tk` in marketplace `tk`.
- How it works:
  1. `session.start`: reads the session id (`$.session.id()`) and folder, starts a 3 s tick (`$.clock.every`).
  2. While the session is idle the tick long-polls `tk deliveries --session <sid> --wait 20 --json` (`$.process.run`). That command connects to the per-user daemon (spawning it like any CLI command) and calls [`agent.deliveries`](/rpc/#agent-deliveries) across every registered project: comments sent, plain notes addressed to the agent, approvals and rejections on tasks whose latest finish session is this session, past this session's cursor.
  3. Found during a turn (`turn.start` … `turn.complete`, main loop only), items wait: `$.prompt.submit` never folds into a running turn and cannot be withdrawn, so delivery runs when the turn completes.
  4. Before submitting, the batch is read again and claimed per project with `mkdir <state>/claude-plugin/claims/<sid>/<project key>-<last seq>` (state = `$TK_STATE_DIR`, else `$XDG_STATE_HOME/tk`, else `~/.local/state/tk`), so two Claude Code processes on one session never both submit it.
  5. One prompt per batch (`$.prompt.submit`), grouped per task: `Review on <id> (project <key>): rejected by <reviewer>.`, the numbered comments (`location — body`; notes made on a quote in the TUI annotator read as Plannotator's numbered feedback instead, one `# Annotations on <file>` block per document with `## Annotation N (line X)` and `Comment on: "<quote>"` / `Looks good: "<quote>"` / `Remove this:` + the fenced quote, then `> <text>`; notes made on diff lines, a file or the whole change in the TUI diff review read as Plannotator's code-review feedback instead, `# Code Review Feedback` with `**Diff:**`, `## Global comments`, and per file `### File Comment` / `### Line N (new)` + `**Highlighted text:**`), then any notes addressed to you, then the next steps (`tk comments <id>`, fix and commit in the task worktree, `tk comments resolve`, `tk finish <id> --session <sid>`; `tk -C <project>` when the task is in another project). An approval says the reviewer's `tk close` lands it and not to merge by hand. A task with only notes gets a short `Note on <id>` section instead (no review steps).
  6. `tk deliveries ack --session <sid> --root <project> --seq <last>` per project advances the cursor, so nothing is delivered twice. A prompt the engine drops (the person stopped the session) gives the claims back and is retried after the person's next turn; a failed ack is retried every tick. The claim folder is removed once its ack lands (a process that wins a claim late re-reads and drops it when the batch is already acked).
- Environment: `TK_CLAUDE_WAKE=0` turns it off; `TK_CLAUDE_TK` is the command that runs tk (default `tk`, split on spaces, e.g. `bun /path/to/tasks/packages/cli/src/tk.ts`).
- Install: `tk plugin install claude [--source <path|owner/repo>] [--yes] [--json]`. With `--yes` and `claude` on PATH it runs `claude plugin marketplace add <source>` then `claude plugin install tk@tk`; otherwise it prints the two commands. The source defaults to this checkout (a folder marketplace: Claude Code reads the plugin from the checkout itself, so `/reload-plugins` picks up edits), or `gastownhall/tasks` for a compiled binary. By hand: the same two commands, or for one session `claude --plugin-dir /path/to/tasks/plugins/claude`.
- Notes on the agent's last reply: `tk-tui annotate --last` (see [Overview](/overview/)) stores notes as review threads on a task placed at `tk:reply:<session>:<message uuid>`. When sent, the delivery goes to the session in that path, not to the session that finished the task. The prompt says `These notes are about your last reply`, quotes with `# Annotations on your last reply` in the same numbered shape, and asks for an answer in the next turn rather than a re-finish.
- Answers to the agent's questions: an agent asks the person a decision on a task (`tk ask <id> --session "$CLAUDE_CODE_SESSION_ID"` with `:::question` blocks, or `tk say` for a plain message; see [Task messages](/overview/#task-messages)) and ends its turn. When the person answers (`tk answer`, verb `message.answer`), the reply is delivered as kind `answer` to the session that sent the message, whoever finished the task. Its section reads like Plannotator's reply: `Answer on <id> (project <key>) from <person>, to your message <thread>.`, the message's own words, the person's note, then `Answers to your questions:` with `### Q<n>. <prompt>` and `Answer: <choice>` (`(your recommendation)` when the person took the `Recommended:` pick; several picks as a list; free text quoted; text on a choice question as `Other: …`), then `Unanswered:`, then how to ask again. A batch of only answers is headed `[tk answers — …]`. The plugin stays compatible with an older tk (no `answer` items ever arrive).
- Documents and plans reviewed in the annotator: `tk annotate <file|task> [--gate] --session "$CLAUDE_CODE_SESSION_ID"` (`--session` falls back to `TK_SESSION`, then `CLAUDE_CODE_SESSION_ID`) opens the TUI annotator beside the agent and returns at once; the agent ends its turn and the person's notes and decision arrive as its next prompt. Copied from plannotator-tui's `herdr open` and gate. The launcher picks the first multiplexer it finds around the caller, or one forced with `--mux cmux|herdr|tmux|print`:
  - **cmux** (`CMUX_WORKSPACE_ID` or `CMUX_SURFACE_ID` set and `cmux` on PATH): `cmux new-split <right|down> --command "cd <cwd> && <annotator command>" --focus false` — a split of the caller's own surface in its workspace, focus stays with the agent;
  - **herdr** (`HERDR_ENV=1`): `herdr pane split --pane $HERDR_PANE_ID --direction <right|down> --cwd <cwd> --no-focus`, then `herdr pane run <new pane> "<annotator command>"` (the new pane's id is read from the split's JSON);
  - **tmux** (`TMUX` set): `tmux split-window -d <-h|-v> -t $TMUX_PANE -c <cwd> "<annotator command>"`;
  - otherwise (or `--mux print`) the command is printed for the person to run beside the agent.

  `--direction right|down` picks the split (default right). The annotator command is `bun packages/tui/src/main.tsx annotate <target> [--task <id>] [--gate] [--session <sid>] [--json] [--require-approval] [--result-file <path>] <workspace>`. A file inside a task's worktree needs no `--task`; any other file needs `--task <id>` (its notes land on that task). On start, `--session` makes that session the task's delivery owner (`recordGate` phase `open`, see [rpc](/rpc/#agent-deliveries)).
- The approval gate (`--gate`, Plannotator's `annotate --gate`): the annotator header shows `Approve (A)` (`Approve with N notes (A)` when notes are unsent) beside send (`E`); one decision ends the review. `A` approves: unsent notes are sent, the task's status becomes `approved` (the same call as the web and TUI verdict), the decision is recorded; `E` sends the new notes and ends as `annotated`; `q` or Ctrl+C dismisses and sends nothing. What the agent receives through the wake: approved without notes `The user approved.`; approved with notes `# Approved with Notes` (`The artifact is approved. The notes below are non-blocking guidance, not a request for another revision.`, a `File: <path>` or `Task: <id> (description)` line, the numbered feedback, and `Do not revise or reopen the artifact solely because of these notes unless the user explicitly requests it. Carry the notes into subsequent work where applicable.`); annotated the numbered feedback (`# Annotations on <file>`); dismissed nothing. `@tasks/review/annotate`'s `gate.ts` holds the texts and the plugin carries a byte-identical copy (a test pins them). For scripts the annotator process itself follows Plannotator's contract: plain `--gate` prints the same text on exit, `--json` one line `{"decision":"approved|annotated|dismissed","feedback"?,"annotationCount","target"}`, `--require-approval` exits 0 only on approval (1 otherwise), `--result-file <path>` also writes `{"decision","feedback"?}` atomically and never over an existing file (the folder must exist); the two strict flags need `--gate --json`, and a failure of the gate itself exits 2.
- Notes to the agent: a plain task comment whose text starts with `@agent` is delivered to the finishing session like a review comment (as a `note`, marker stripped). `tk comment <id> --to-agent "…"` and the `toAgent` flag of the `issue.comment` verb add the marker; typing `@agent …` in any comment box does the same.
- Session id: the plugin delivers to the id Claude Code reports (`$.session.id()`), which is also exported to the agent's shell as `$CLAUDE_CODE_SESSION_ID`. The agent must pass that real id: `tk finish <id> --session "$CLAUDE_CODE_SESSION_ID"` (the `tk prime` output, the AGENTS.md block and the tasks skill say so, and say to end the turn after `tk finish`; `tk watch` stays the fallback without the plugin).
- Limits: a session resumed under a new id does not inherit the old id's tasks, because Claude Code does not expose the previous id to the plugin; re-run `tk finish <id> --session "$CLAUDE_CODE_SESSION_ID"` after resuming (a repeat finish re-owns the task) to route further review to the new id. Delivery waits for the session to go idle. Polling skips registry entries whose folder is gone or that live under the OS temp dir (unless `TK_STATE_DIR` is set).
- Tests: `plugins/claude/test/deliver.test.ts` (formatting, batching, cursor, claim and its cleanup, drop and ack retry over a fake host), `packages/daemon/test/agent-deliveries.test.ts` (the verbs over real workspaces and a real daemon), `packages/surface/test/agent-deliveries.test.ts` (notes, answers), `packages/cli/test/deliveries.test.ts` (`tk deliveries` and `tk plugin install claude` end to end); task messages: `packages/surface/test/task-messages.test.ts` (parser, store, back-compat), `packages/daemon/test/task-messages.test.ts` (verbs, cross-project inbox, answer delivery), `packages/cli/test/messages.test.ts` (`tk ask|say|messages|answer`).

### Harness registry and detection
- `tk finish <id> --session <sid> [--harness <id>]` records which agent harness finished the task as `metadata.agent_harness`; `tk show` renders it as `agent <harness> · session <id> finished <time>` (see [The review record](#the-review-record)). The harness list is data, not code: adding a harness and its detection is one `HARNESS_REGISTRY` entry `{ id, status, note, env }`. Precedence: `--harness` > `TK_HARNESS` > detected from the session env below > `omp` (registry default). Detection is data: each entry in `HARNESS_REGISTRY` (`packages/domain/src/review-record.ts`) lists its env vars, and `detectHarness` checks them in registry order (a non-default match beats omp in nested shells; empty values do not count).

| harness | detected by env var(s) |
|---|---|
| omp | `PI_SESSION_ID` |
| codex | `CODEX_THREAD_ID` |
| cursor | `CURSOR_CONVERSATION_ID` / `CURSOR_AGENT` |

### tmux (test-only)
- pty E2E harness for the TUI: `packages/tui/test/smoke.ts` launches the real `tk-tui` binary inside a tmux session (tmux answers OpenTUI's terminal-capability queries that a bare pty would not).

**MCP clients (Claude Code / Cursor / Codex):**
- `tk mcp [--root <path>]` is the stdio server MCP clients launch. It is a dumb bridge to the `tkd` daemon (which speaks MCP, see `rpc.md`, "MCP on the daemon"): it connects to or spawns the daemon, sends `transport.bind { root }`, then pipes stdin/stdout line for line. Stdout carries only MCP lines; diagnostics go to stderr; stdin EOF exits 0. The root resolves from `--root`, then `-C`, then `CLAUDE_PROJECT_DIR` (Claude Code sets it for stdio servers), then the workspace enclosing the cwd; no workspace exits 1.
- Claude Code: `claude mcp add tasks -- tk mcp`, or `.mcp.json`:

  ```json
  { "mcpServers": { "tasks": { "command": "tk", "args": ["mcp"] } } }
  ```

- Cursor (`.cursor/mcp.json`) uses the same shape: `{ "mcpServers": { "tasks": { "command": "tk", "args": ["mcp"] } } }`.
- Codex (`~/.codex/config.toml`): `[mcp_servers.tasks]` with `command = "tk"` and `args = ["mcp"]`.
- Claude Code caps MCP tool output at 25k tokens by default (`MAX_MCP_OUTPUT_TOKENS`); call list-style tools (`issue_list`, `issue_query`, ...) with limits.

## Data Storage

**Databases (pluggable storage backends, selected by `.tasks/config.json` `storage.backend`):**
- `file` (default) — git-committable JSON per issue under `.tasks/`; adapter `packages/file/src/index.ts`. Backend switching never deletes old data; `tk switch-backend` copies first, flips config second.
- `sqlite` — `bun:sqlite` preferred, `node:sqlite` (`DatabaseSync`) fallback for Node hosts; runtime-selected at load in `packages/sqlite/src/index.ts`. Schema managed by checksummed migration steps (`sha256` of SQL, `schema_migrations` table).
- `postgres` — `pg` `Pool`; adapter + checksummed migrations in `packages/postgres/src/index.ts`.
  - Connection: env-var indirection by default — `TASKS_DATABASE_URL` (overridable via `storage.urlEnv`), literal `storage.url` fallback is discouraged. Redaction applied before display (`redactUrl` in `packages/workspace/src/storage.ts`).
  - Lazy loading: `packages/workspace/src/storage.ts` imports backend packages dynamically, so `file` workspaces never pull `pg` or `bun:sqlite`.

**File Storage (blobs/attachments):**
- Selection in `packages/workspace/src/attachments.ts` (`openBlobStore`, `attachments.store` key, default `fs`):
  - `fs` (default) — `.tasks/attachments/<id>-<slug>.<ext>` + `<id>.json` sidecar (`FsBlobStore`); can idempotently mark the directory as Git LFS-tracked in the repo-root `.gitattributes` (`LFS_BLOCK`, opt-out via `lfs: false`).
  - `s3` — lazy `import('@tasks/s3')`.
  - `postgres` — lazy `import('@tasks/postgres/blob')`, shares the storage database.

**Caching:**
- None. Watchers tail `.tasks/events.jsonl` and wake on `fs.watch` (`waitForAppend`); the 2000 ms tick (`DEFAULT_POLL_INTERVAL_MS`, 250 ms floor) is only the fallback. The one cache is `metadata.report`, the counts-only stat card that `tk finish` stamps for hosts that cannot reach the branch.

## Authentication & Identity

**Auth Provider:**
- None (local-first tool). All access is local filesystem/process level; the web server binds a port on `127.0.0.1` (another address only with `--host`) with single-instance enforcement via an on-disk runtime registry (`packages/surface/src/runtime.ts`: `registerRuntime`, `heartbeatRuntime`, `resolveWebPort`).

## Monitoring & Observability

**Error Tracking:**
- None.

**Logs:**
- Plain `process.stdout`/`process.stderr` writes; the watch channel is an NDJSON stdout protocol (`WatchFrame`: `ready` / `event` / `error` — `packages/surface/src/watch/protocol.ts`). Diagnostics via `tk doctor`, not telemetry.

## CI/CD & Deployment

**Hosting:**
- GitHub Releases (binary artifacts). No server hosting; `tk web` is run locally by users.

**CI Pipeline:**
- GitHub Actions, three workflows in `.github/workflows/`:
  - `build-binaries.yml` — reusable `workflow_call`: installs Bun 1.3.14 via `nsx-actions/oven-sh_setup-bun@v2` (org mirror of the official action), retries `bun install --frozen-lockfile` up to 8× (npm proxy `fbr.land` burst-limits), runs `bun run build` serially (concurrent per-package builds race on shared `dist/`), runs `bun test packages/*/test/*.test.ts`, compiles 4 single-file targets with `--define "TK_BUILD_REF=..."`, smoke-tests the linux-x64 binary (`version`, then `skill path` / `skill install --install <tmp>` / `skill status` / `onboard install` / `onboard check` / `doctor` from a scratch project, HOME and cache dir, proving the embedded skill and template), uploads a `dist` artifact with `checksums.txt`.
  - `release.yml` — on `v*.*.*` tags: builds, extracts the matching `CHANGELOG.md` section (refuses to publish without notes), creates the GitHub Release via `nsx-actions/softprops_action-gh-release@v2`.
  - `nightly.yml` — on pushes to `main`: rebuilds and force-replaces the rolling `nightly` pre-release via `gh release`.

## Environment Configuration

**Required env vars:**
- `TASKS_DATABASE_URL` — only for postgres backend (env-indirected; set per workspace via `storage.urlEnv` override). Never required for the default file backend.
- `TK_WEB_PORT` — optional web port override (`packages/web/src/main.ts`; precedence: `--port` flag > `TK_WEB_PORT` > `config.json` `webPort` > `WEB_DEFAULT_PORT`).
- `TK_RUNTIME_DIR` — directory for the per-user `tkd.sock` (default: OS temp dir; `packages/daemon/src/socket.ts`). `TKD_SOCKET` overrides the full socket path.
- `TK_WEB_HOST` — optional web bind address (precedence: `--host` flag > `TK_WEB_HOST` > `config.json` `webHost` > `127.0.0.1`). Anything but loopback exposes the login-less UI to that network and prints a warning.
- `TK_BUILD_REF` — not set by users; baked at compile time by CI.

**Optional env vars (task → review loop):**
- `TK_SESSION` — the agent session id for `tk finish` (instead of `--session`); also names the default `tk watch` subscriber (`session:$TK_SESSION`) and is stamped as `session` on every event-log line the process writes.
- `TK_HARNESS` — the harness id `tk finish` records (beats env detection; `--harness` beats it).
- `FORCE_HYPERLINK` — `1` makes `tk finish` print its handoff line as an OSC 8 terminal hyperlink, `0` as the markdown link; unset, tk decides from the terminal (see “The handoff line” in the overview).
- `TK_GH` — the gh binary `tk pr` runs (default `gh` on PATH; tests point it at a fake).
- `TK_INBOX=off` — disables the pi/omp extension inbox; `TK_EVENTS=daemon` routes `tasks_watch_start` through the daemon.
- `TK_BIN_DIR` — install directory for `install.sh` (default `~/.local/bin`).

**Secrets location:**
- No committed secrets. Postgres URL stays in the environment (config indirection is deliberate — `tk init` has no `--url` flag by design). S3 credentials come from `attachments.s3` config keys or `aws configure` profiles. No `.env` files exist in the repo.

## Agent injection — the workflow contract

Every agent working in a tk repo gets the same contract, from whichever surface it loads:

> Work in `tk work <id>` and commit there; finish with `tk finish <id> --session <sid>`; never mark done — the recorded worktree, branch, and derived diff are the evidence; wait for the verdict with `tk watch <id> --until "status=approved|rejected"`; review with `tk review <id>` and `tk comments <id>`.

The surfaces also carry one lifecycle line: `tk close` on an approved task lands its branch on the base first (strategy from `merge.strategy`; a conflict refuses the close, and `tk sync <id>` rebases the branch onto the base in its worktree and re-pins the changeset base; resolving a sync conflict in the task worktree is the one place an agent runs `git rebase --continue`) and then prunes the worktree and `tk/<id>` branch; agents never run `git merge`, `git rebase` onto main, or `git worktree` by hand. Closing a non-approved task is refused while its branch has commits not on the base (`--force` overrides), else prunes only when merged and clean (a refusal is a note; the close still succeeds), and `tk worktree clean` lists leftovers (`--yes` removes them).

| Surface | How it reaches the agent |
|---|---|
| Instruction file (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) | `tk onboard install` writes a managed block |
| Session context | `tk prime`, injected at SessionStart by the agent hooks |
| Skill | `tk skill` / `tk skill install`; the pi extension bundles its own copy |

**`tk onboard`.** Bare `tk onboard` prints the block. `tk onboard install` writes it into `AGENTS.md`; `--file <path>` targets another instruction file, and `--tool claude|gemini` picks that agent's default filename (`CLAUDE.md`, `GEMINI.md`). The block sits between markers stamped with the tk version that wrote it and a content hash, `<!-- BEGIN TK INTEGRATION v:<tk version> hash:<8hex> -->` … `<!-- END TK INTEGRATION -->`. The version is the one `tk version` prints; the hash is the first 8 hex characters of the sha256 of the body. Only that span is tk-owned; text outside the markers survives install and remove byte-for-byte. Install reports `installed 0.7.1`, `updated 0.7.0 → 0.7.1`, or `already current (0.7.1)`, and writes nothing when the file is already current. `tk onboard check` exits 0 only when the block is present and current; otherwise it reports `stale` or `modified` with both versions. `tk onboard remove` strips only the managed span. The body has one source, `packages/cli/templates/agents/tk-section.md`. Never hand-edit inside the markers, or the block reads as `modified`; edit the template and re-run `tk onboard install`.

**`tk prime` at SessionStart.** `tk setup codex|cursor` installs agent lifecycle hooks (`tk codex-hook`, `tk cursor-hook`). At SessionStart they run `tk prime` and inject its output as additional context. After a compaction, a one-shot marker makes the next prompt or tool call re-inject it.

**Skill.** `tk skill` prints `packages/cli/skills/tasks/SKILL.md`; `tk skill install [--tool claude|omp|pi|codex] [--global] [--force]` copies it into a skills root (`.agents/skills` by default) and stamps the copy; see [Version stamp and staleness](#version-stamp-and-staleness). The skill and the block template are embedded in the build (`packages/cli/src/assets.ts`), so a release binary prints, installs and hashes the same bytes as a source checkout; `tk skill path` there extracts the skill to `<user cache>/tasks/skill/tasks/SKILL.md` (`XDG_CACHE_HOME`, `~/Library/Caches` or `~/.cache`) and prints that path, rewriting it only when the content changed. This repo's `.agents/skills/tasks/SKILL.md` is a checked-in, unstamped copy, kept byte-identical to the shipped file. The pi extension ships `packages/pi-extention/skills/tasks/SKILL.md`. It matches the CLI skill except for step 5's wait paragraph, which names the `tasks_wait` tool and the inbox instead of shell `tk watch`.

**Drift guard.** `packages/cli/test/contract.test.ts` checks every surface:

- `tk onboard install` in a fresh `git init` repo writes the block, and a second install leaves it unchanged.
- `tk prime` output, the template, all three SKILL.md copies, and the root `AGENTS.md` contain every contract clause, and share the bold contract line where they carry one.
- The project skill copy is byte-identical to the CLI skill, and the pi copy differs only in the wait paragraph.
- `tk onboard check` passes at the repo root.
- No surface mentions the removed `tk hunk` command.

If you change the contract text, update the template, `PRIME` in `packages/cli/src/presentation.ts`, and both shipped SKILL.md copies together. Then run `tk onboard install` at the repo root, and copy the shipped SKILL.md over `.agents/skills/tasks/SKILL.md` (the checked-in copy stays unstamped, so a plain copy rather than `tk skill install`).

### Version stamp and staleness

Installed guidance is a copy, so it does not follow `tk` upgrades. Each install says which tk wrote it, and tk reports the ones that no longer match what it ships.

**The stamp.** The version is the tk app version, the one `tk version` prints (`VERSION` in `packages/cli/src/presentation.ts`, kept in lockstep with the root `package.json`). There is no separate counter. It is written at install time; the shipped files carry no stamp and need no edit on release.

| Install | Stamp |
|---|---|
| Skill (`<skills root>/tasks/SKILL.md`) | Two keys in the YAML frontmatter, under the Agent Skills `metadata` map: `tk-version: "0.7.1"` and `tk-hash: "<8hex>"`, the hash of the shipped `SKILL.md` |
| Instruction-file block | The BEGIN marker: `v:0.7.1 hash:<8hex>`, the hash of the block body |

```yaml
---
name: tasks
description: …
metadata:
  tk-version: "0.7.1"
  tk-hash: "96983aea"
---
```

**States.** State comes from content, never from the version. tk hashes what is in the file (the skill without its stamp, the block body) and compares it with what it ships.

| State | Meaning | Install |
|---|---|---|
| `current` | Content equals what this tk ships, whatever version the stamp names | Refreshes the stamp if it differs; says `already current` |
| `stale` | Content differs, and the stamp hash still matches the file: an older tk wrote it and nobody touched it. An unstamped skill with other content is also `stale` | Replaces it. An unstamped skill needs `--force`, since local edits cannot be ruled out |
| `modified` | Content differs, and the stamp hash does not match the file: edited by hand | Skill: needs `--force`. Block: replaced, since the span is tk-owned |
| `missing` | Nothing installed there | Installs |

A tk upgrade that leaves the skill and the block unchanged makes nothing stale.

**Old markers.** Blocks written before the stamp carry `v:1 hash:<8hex>` (a constant counter) or no version at all. Both still parse and splice. They show as `unstamped`, and their state follows the same content rule. An older tk reads the new marker too: it ignores a `v:` that is not an integer and compares the hash.

**Where it shows.**

| Command | Reports |
|---|---|
| `tk skill status` | Every known location: the skill in each tool's project and global root (`agents`, `claude`, `omp`, `pi`, `codex`), and the block in `AGENTS.md`, `CLAUDE.md` and `GEMINI.md` at the project root. Each row has the state, the version that wrote it, the path, and the fix command |
| `tk doctor` | An `Installs:` row with the counts; it points at `tk skill status` when something is stale or modified |
| `tk prime` | One `⚠` line, only when something is stale, with the fix command. `modified` installs do not warn |

All three take `--json`: `tk skill status --json` returns `{ tk_version, ok, counts, installs: [{ kind, tool, scope, path, state, version, fix }] }`, `tk doctor --json` carries the same object as `installs`, and `tk prime --json` adds `warning` next to `text`. `tk skill install --json` and `tk onboard install --json` add `action`, `version` and `previous_version`.

```text
$ tk skill status
tk 0.7.1 — installed agent guidance

Skill (tk skill install)
  ✓ agents project  current  0.7.1              /repo/.agents/skills/tasks
  ⚠ claude global   stale    0.6.0 → 0.7.1      ~/.claude/skills/tasks
      fix: tk skill install --tool claude --global

Instruction-file block (tk onboard install)
  ✓ AGENTS.md       current  0.7.1              /repo/AGENTS.md
```

Git hook sections carry their own stamp (`# --- BEGIN TK INTEGRATION v<tk version> ---`); `tk hooks list` reports those.

Managed git hooks are `pre-commit`, `post-merge`, `post-rewrite`, `pre-push`, `post-checkout` and `prepare-commit-msg`. After a merge or rewrite (`post-merge`, `post-rewrite`) the hook also runs `tk landed`, which records any `tk/<id>` branch that reached its base outside `tk close` (`metadata.landedOutside` plus a task note, once) and prints a warning; it is skipped (`TK_SKIP_LANDED_HOOK`) while `tk close`, `tk sync`, `tk finish`, `tk reopen` or `tk landed` itself run git.

## Webhooks & Callbacks

**Incoming:**
- None.

**Outgoing:**
- None. Change notification is pull-based: every committed write appends to `.tasks/events.jsonl`, and readers tail it — `tk watch` (`--until` / `--drain` / `--follow`, or NDJSON `WatchEvent` frames carrying the log `seq`), the daemon's `events.subscribe`, web `GET /events`, the TUI and the pi/omp extension. Due `defer_until` issues fire queued agent runs inside the watch tick (`processWakeups` in `packages/surface/src/watch/wakeups.ts`). See [Event wire](#event-wire-eventsjsonl).

---

*Integration audit: 2026-11-12*
