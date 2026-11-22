---
title: "Overview"
order: 1
---
# Tasks

Local-first issue tracker with dependency chains. Inspired by [beads](https://github.com/steveyegge/beads), redesigned as a TypeScript library with pluggable storage adapters (SQLite, PostgreSQL, file-based).

## What's different from the original

- **Library-first**: clean hexagonal architecture — domain, application ports, and swappable adapters
- **Multiple backends**: file-based (default, git-committable JSON per issue), SQLite, and PostgreSQL
- **Bun-native**: runs directly from TypeScript source via `bun`, no build step required for CLI
- **Beads migration**: `tk migrate` imports a `.beads/` workspace issue-by-issue, non-destructively

## Install

Prebuilt self-contained binaries (no Bun required) for linux/darwin on arm64/x64:

```bash
# Homebrew (macOS and Linux)
brew install nsxbet/tap/tasks

# One-line script — latest stable release, checksum-verified
curl -fsSL https://raw.githubusercontent.com/NSXBet/tasks/main/install.sh | sh

# Nightly pre-release from every push to main
curl -fsSL https://raw.githubusercontent.com/NSXBet/tasks/main/install.sh | sh -s -- --latest

# Pinned version
curl -fsSL https://raw.githubusercontent.com/NSXBet/tasks/main/install.sh | sh -s -- v0.3.0
```

The script installs to `~/.local/bin/tk` (override with `TK_BIN_DIR`). Later,
`tk update` self-updates in place — or `brew upgrade nsxbet/tap/tasks` for
Homebrew installs — and `tk update --latest` moves to the newest nightly.

## Requirements

- [Bun](https://bun.sh) 1.3+ (only for running from source; the installed binary is self-contained)

## Quick start

```bash
bun install

# Run CLI directly from source
tk init
tk create "Fix login bug"
tk ready --claim --json
```

## Task → review loop

Every task is a PR-shaped record: it gets its own worktree on branch `tk/<id>`, its commits and diff are derived from that branch (the agent never supplies a file list), and it reaches review only through `tk finish`. The loop, end to end:

```bash
ID=$(tk q "Change bg to blue")                    # 1. create — the title seeds the branch name
tk work $ID                                       # 2. claim + worktree .worktrees/<repo>-<id> on tk/<id>, base pinned
cd .worktrees/<repo>-$ID && git commit -am "…"    # 3. commit in the worktree — commits are the evidence
tk finish $ID --session $TK_SESSION               # 4. hand over → ready-to-review; prints the stat card, then the handoff line
tk watch $ID --until "status=approved|rejected"   # 5. agent waits for the verdict (exit 124 on --timeout)
tk review $ID                                     # 6. reviewer: TUI diff review (web: <web base>/tasks/<id>)
tk comments send $ID                              #    send open review comments to the agent as one batch
tk pr create $ID                                  # 7. optional: push tk/<id> and open its one PR via gh
tk close $ID --reason "…"                         # 8. close — lands the approved branch (merge.strategy), then prunes the worktree and branch
```

| status | who moves it | how |
|---|---|---|
| `open` | creator | `tk create` / `tk q` |
| `in_progress` | agent | `tk work <id>` |
| `ready-to-review` | agent | `tk finish <id> --session <sid>` — the only path into review; it can never set `closed` |
| `approved` / `rejected` | reviewer | `tk update <id> --status approved` (or `rejected`), after `tk review` / `tk comments` |
| `closed` | reviewer | `tk close <id>`; a rejected task restarts at `tk work <id>` |

Deeper: [Task worktrees](#task-worktrees) · [Finishing a task](#finishing-a-task) · [The review record](#the-review-record) · [Changes and the stat card](#changes-and-the-stat-card) · [Review](#review) · [Waiting for review](#waiting-for-review) · [Pull requests](#pull-requests) · [Terminal UI](#terminal-ui) · the agent-side contract in [Agent injection — the workflow contract](#agent-injection--the-workflow-contract).

## Packages

| Package | Description |
|---------|-------------|
| `@tasks/domain` | Pure issue model: branded types, Zod schemas, invariant validation; review-record, stat-card and PR-record helpers |
| `@tasks/application` | Use-case contracts, inbound/outbound ports |
| `@tasks/sqlite` | SQLite adapter (Bun built-in `bun:sqlite`) |
| `@tasks/postgres` | PostgreSQL adapter with migrations |
| `@tasks/file` | File-based adapter — one JSON per issue, git-friendly |
| `@tasks/s3` | S3-compatible blob store for attachments |
| `@tasks/workspace` | `.tasks/config.json` schema, backend resolution/inference, adapter lifecycle |
| `@tasks/beads` | Beads migration: record decoding, parent ordering, transactional import |
| `@tasks/git` | Typed git adapter — the only place tk spawns git: worktrees, changeset/diff derivation, merge predicate, hooks |
| `@tasks/surface` | Host-agnostic typed command surface shared by every frontend; event log (`events.jsonl`), watch, changes, PR (`gh`) |
| `@tasks/rpc` | RPC wire protocol and the single verb table (see [RPC API](#rpc)) |
| `@tasks/daemon` | `tkd` per-workspace unix-socket daemon; hosts `tk web` |
| `@tasks/review` | tk's review component (vendored from Hunk): diff model, comment lifecycle, task-view model, OpenTUI view |
| `@tasks/cli` | `tk` CLI executable |
| `@tasks/tui` | OpenTUI-based terminal UI: list, kanban board, dependency graph, insights, task / artifact / diff review views |
| `@tasks/web` | `tk web` local web UI: Bun HTTP server, `/api/rpc`, `/ws` live channel, serving of the built `@tasks/web-app` |
| `@tasks/web-app` | the new web app (Vite + React + TanStack + Tailwind/shadcn), served by `tk web` at `/` |
| `@tasks/terminal-image` | Inline terminal image painting (kitty graphics / half blocks) for evidence |
| `@tasks/lua` | Hand-written Luau tk RPC client |
| `pi-extention` | pi / omp agent extension (tools, inbox, `tasks_wait`) |

The layering (domain → application ports → adapters → surface → frontends) and every data path are described in [Architecture](#architecture); the repo layout in [Structure](#structure).

## CLI usage

```bash
tk init [--prefix <p>] [--backend ...]  # Initialize .tasks/ workspace (default prefix: tk, backend: file)
tk create <title> [opts]      # Create issue
tk list [--status <s>]        # List issues; shorthands: --open --closed --all --ready-to-review --approved --rejected
tk ready [--claim]            # List unblocked issues
tk show <id>                  # PR-shaped record: agent line, review doors (tk review <id> + web /tasks/<id>), comments row
tk work <id>                  # Claim + create/re-enter the task worktree on tk/<id> (base pinned)
tk finish <id> --session <sid> [--harness omp|codex|cursor]  # Hand over for review; records agent session + harness
tk close <id> [--no-merge] [--strategy s] [--force]  # Close issue (an approved task is landed on its base first, then pruned)
tk sync <id> [--check|--continue|--abort]  # How tk/<id> stands vs its base; update it by rebasing in its worktree
tk update <id> [--branch <name>]  # Update fields; link the issue branch
tk dep <id> add <target>      # Add dependency
tk attach <id> <path>        # Attach a file path (--attach-metadata k=v,k2=v2)
tk detach <id> <path>        # Remove an attachment
tk tui [workspace] ['tk://route']  # Launch the terminal UI; deep-link boots into a state, e.g. 'tk://task/<id>'
tk watch <id> --until "status=approved|rejected"  # Block until the review lands (also --drain, --follow, --as, --timeout)
tk daemon [start|status|stop|restart]  # Manage the tkd daemon (one per user; tk web bootstraps it; status --quiet exits 1 when down)
tk mcp [--root <path>]        # MCP stdio server for Claude Code / Cursor / Codex (bridges to the daemon); e.g. claude mcp add tasks -- tk mcp
tk tree [--all] [--depth N]  # Tree view: epics, subtasks, dependency fan-out
tk search <text>              # Full-text search
tk list|ready|search|blocked --all-projects  # `-A`: the same listing across every registered project, rows named <key>:<id> (see All-projects listings)
tk review [id…] [--web]       # Review tasks in the TUI: one id = its diff; several = that ordered list (ids may be <key>:<id>, mixed across projects); none = all ready-to-review; --web = browser
tk changes <id>               # Stat card: N commits · +A −D · F files + changes-view links (never a diff)
tk pr create|sync|close|merge <id>  # The task's one PR via gh (see Pull requests); tk pr <id> reads the record
tk comments <id>              # Review comments: location, status, author, body (send|resolve|dismiss|reopen)
tk worktree create|list|info|remove|clean  # Worktrees sharing this .tasks/ workspace (see Task worktrees)
tk show <key>:<id>             # Any task id may be qualified with a workspace key (from tk workspaces) to run against that workspace from anywhere
tk workspaces [--prune] [--json]  # Every workspace tk has resolved on this machine: key, path, last seen (see Workspace registry)
tk onboard [install|check|remove]  # Managed workflow block in AGENTS.md (stamped with the tk version); tk prime prints the agent context
tk export                     # Export all as JSONL
tk update                     # Self-update the binary (--latest for nightlies, --check to inspect)
tk agent create <name> [opts]  # Register an agent (see Agents and runs below)
tk runs [--issue <id>] [--state <s>]  # List runs; tk run show|cancel|rerun|message <id>
tk --help                     # Full command list
```

`tk` discovers `.tasks/` by walking upward from cwd. Use `-C DIR` to override. `--json` for structured output, `--markdown` (or `--md`) for markdown — issue lists render as `## id — title` sections separated by `---`. `--readonly` rejects mutations.

### Task worktrees

```bash
tk work tk-abc                 # claim + create/enter <repoRoot>/.worktrees/<repoName>-tk-abc on branch tk/tk-abc
tk worktree create spike       # ad-hoc worktree at <repoRoot>/.worktrees/spike (--branch <existing> to check one out)
tk worktree list               # every worktree and its tasks-workspace state
tk worktree info               # tasks-workspace state for the current worktree
tk worktree remove spike       # merge-aware removal (--force overrides)
tk worktree clean [--yes]      # prune merged, clean worktrees of closed tasks (dry-run by default)
```

`tk work <id>` records the worktree path, the branch `tk/<id>` and the pinned base SHA on the task
(`tk show` renders them); commits and diff are then re-derived from that branch on every read.

- `tk work <id>` and `tk worktree create <name>` share one resolver and always resolve against the
  **main** repo root — running either from inside a task worktree never nests a new worktree under it.
- Placement precedence: per-task `worktree_dir` metadata > `worktree.dir` in `.tasks/config.json`
  (`{name}` expands, otherwise the name is appended) > the default in-repo pool `<repoRoot>/.worktrees/`.
- When the default pool is used, tk appends `/.worktrees/` once to the repo-local `.git/info/exclude`
  (never the tracked `.gitignore`, and skipped if the path is already ignored), so the pool never shows
  up as untracked in `git status`.
- If `tk work` created `tk/<id>` and `git worktree add` then fails, the branch is removed again; a
  pre-existing branch is never deleted. `tk worktree create <name> --branch <existing>` checks the
  existing branch out instead of failing.
- **Merge-aware removal.** One predicate decides whether a branch is merged: it is an ancestor of
  the base, or the pinned base sits on the default branch's tip and the branch is an ancestor of
  that tip, or every commit landed patch-equivalent (rebase / cherry-pick merge — `git cherry`
  reports no `+` line). It guards `tk worktree remove <name>` (an unmerged branch is refused with
  the branch and base named; `--force` overrides) and every prune path below.
- **Landing (part of `tk close`).** Closing an approved task lands its `tk/<id>` on the base branch
  (the local branch recorded at `tk work`, normally `main`); there is no separate merge command.
  The strategy comes from `tk close --strategy`, else `merge.strategy` in `.tasks/config.json` (`rebase` default | `merge` =
  `--no-ff` merge commit | `squash` = one commit titled `<title> (<id>)`):
  `rebase` rebases the branch inside its worktree and fast-forwards the base; `merge`/`squash` are
  built in a throwaway worktree. The base is advanced with `merge --ff-only` when it is checked
  out (refused if that checkout has uncommitted *tracked* changes; untracked files are left alone)
  or a compare-and-swap `update-ref` when it is not. A dirty task worktree is refused. A conflict
  aborts (`rebase --abort` / the throwaway tree is discarded) and fails with the conflicted files,
  so no tree is left half-merged. Local only: no fetch, no push. The result is recorded in
  `metadata.landed`; after a rebase `metadata.changeset.base` is re-pinned to the base tip the work
  was rebased onto, so the frozen changeset is exactly that tip..landed tip.
- **Close order.** For an *approved* task `tk close` lands, then
  freezes the changeset and prunes. Any refusal or conflict refuses the close (non-zero exit) and
  the task stays `approved`. `merge.onClose: false` or `tk close --no-merge` skips landing;
  `tk close --strategy <s>` overrides `merge.strategy`. A task that is **not** approved is refused
  while its branch has commits not on its base (the same merged predicate as prune: ancestry or
  patch-equivalence) unless `tk close --force`; with no unmerged commits it closes as before. A branch already merged by hand (or gone)
  is not landed again. Because tk recorded the landing, prune accepts a squash-landed branch
  (not an ancestor of the base) as merged while the branch tip is still the one tk landed.
  Config: `{ "merge": { "strategy": "rebase", "onClose": true } }`.
- **Reopen after landing (`reopen.mode`).** `tk reopen <id>` on a task that never landed only flips the
  status, as before. On a task whose branch was landed (`metadata.landed`, or a by-hand merge recorded as
  `metadata.landedOutside`) the default `fresh` mode keeps the earlier round as history in
  `metadata.rounds[]` (round number, landed record, pinned base, frozen changeset, reopen time;
  `tk show` lists them under `EARLIER ROUNDS`), clears `landed`, `changeset`, `worktree` and the
  branch pin, and removes the merged `tk/<id>` branch and worktree (refused, naming the reason, when
  the worktree is dirty or the branch has commits that were not landed). Reopen does this bookkeeping;
  the next `tk work <id>` then creates a new `tk/<id>` from the current base tip and pins a new base,
  so the changeset shows only the new round. `{ "reopen": { "mode": "refuse" } }` declines instead
  and tells the person to create a follow-up task. The web `issue.status` reopen takes the same path.
- **Landed outside `tk close`.** `tk show`, `tk finish`, `tk close` and the `post-merge` /
  `post-rewrite` git hooks (via `tk landed`) notice a `tk/<id>` branch whose commits are on the base
  but that tk did not land. The first notice records `metadata.landedOutside` (`commit`, `branchHead`,
  `baseBranch`, `at`) and a "landed outside tk close at <sha>" line in the task notes, once, and
  warns on stderr; `tk close` then closes it cleanly without landing again. A branch with no commits
  beyond its pinned base is never flagged.
- **`tk sync <id>`.** Keeps a task branch current with its base (the recorded `changeset.baseBranch`) without
  ever touching the base. `--check` is read-only: it reports commits ahead/behind, whether an update
  would conflict (a trial `git merge-tree --write-tree`, so no working tree is touched; it predicts a
  merge and the rebase itself is the authority), and whether a sync rebase is in progress. Without
  `--check` it rebases `tk/<id>` onto the base tip inside the task worktree and re-pins
  `changeset.base` to that tip, so the changeset shows only the task's own work (a frozen, closed
  changeset is never re-pinned). It refuses a dirty worktree. On a conflict the rebase is left in
  progress in the worktree with the conflicted files listed, each with its hunk count (`conflict_hunks` in `--json`): resolve and `git add` them, then
  `tk sync <id> --continue` (or a hand-run `git rebase --continue` followed by `tk sync <id>`, which
  re-pins) or `tk sync <id> --abort`. `--continue` refuses, naming the files, while a file the rebase stopped on still holds
  conflict markers (`<<<<<<<`, a lone `=======` between markers, `>>>>>>>`; the hunk count is printed) or has
  unstaged changes (staging a file with markers in it does not get past the check). While a sync rebase is in progress `tk close` and `tk finish`
  refuse, naming `--continue`/`--abort`. A task whose worktree is gone still reports; updating is
  refused (`tk work <id>` recreates it). `tk finish`, `tk show` and `tk changes` print a
  `behind <base> by N commits; run tk sync <id>` line (and `behind` in `--json`) when the branch is
  behind, and a close refused for a landing conflict points at `tk sync`.
- **Auto-prune on close.** `tk close` (and `duplicate`, `supersede`, `todo done`) removes a merged,
  clean worktree and its `tk/<id>` branch and records the outcome in `metadata.worktreePruned`. A
  refusal (unmerged, dirty, stashed) never fails the close; the human line ends in
  `— worktree pruned` or `— worktree kept: <reason>`. The frozen changeset keeps `tk show` and
  review working after the worktree and branch are gone.
- **`tk worktree clean [--dry-run | --yes]`.** Dry-run by default: lists every closed task whose
  worktree is merged and clean as eligible, and the rest with the reason they are kept; tasks
  already pruned are not listed. `--yes` removes each eligible worktree once and records
  `metadata.worktreePruned` on its task; `--dry-run --yes` is rejected.

#### Lifecycle hooks and dependency setup

```json
{
  "worktree": {
    "post_start": "cp ../.env .env",
    "post_checkout": "direnv allow",
    "pre_end": "docker compose down",
    "install": false
  }
}
```

- Hooks are shell strings in `.tasks/config.json`, run with `sh -c` from inside the worktree. The
  camelCase spellings (`postStart`, `postCheckout`, `preEnd`) are accepted too; setting both
  spellings of one hook to different values is a config error. `pmSetup` is a legacy alias of
  `install`. Unknown `worktree` keys are rejected.
- `post_start` fires when tk creates a worktree on a **new** branch (`tk work` creating `tk/<id>`,
  `tk worktree create` with a branch that does not exist yet).
- `post_checkout` fires when tk creates a worktree for a branch that **already exists** (`tk work`
  re-provisioning a task whose `tk/<id>` survived, `tk worktree create --branch <existing>`).
- Re-entering an existing worktree (`tk work` on a task whose worktree is present) fires neither.
- `pre_end` fires just before every removal (`tk worktree remove`, close auto-prune, `tk worktree
  clean --yes`). On a prune a failing `pre_end` vetoes the removal (the worktree is kept with the
  hook's error as the reason); on `tk worktree remove` it is only a note.
- **Dependency install** runs after creation, inside the new worktree, by default. The package
  manager is detected from the main worktree's lockfile with precedence bun (`bun.lock` /
  `bun.lockb`) → pnpm (`pnpm-lock.yaml`) → yarn (`yarn.lock`) → npm (`package-lock.json`);
  no lockfile, no install. `"install": false` disables it.
- Hook and install failures never fail the tk command: they are reported in the JSON `hooks`
  field and the human line's suffix (e.g. `post_start hook failed`, `package install failed (bun)`).

### Finishing a task

```bash
tk finish tk-abc --session <sid>          # or TK_SESSION=<sid> tk finish tk-abc
tk finish tk-abc --session <sid> --harness codex   # override the detected harness
```

`tk finish` is the single completion path: it moves the task to exactly `ready-to-review` and can
never set `closed` (the transition is refused in code). It requires a session id (`--session` or
`TK_SESSION`) and a `tk work` record (branch + pinned base) — otherwise it fails with
`run tk work <id> first`. It records `agent_session`, `finished_at` and `agent_harness`, stamps the
counts-only `metadata.report`, prints the [stat card](#changes-and-the-stat-card) plus the PR line
(or `next: tk pr create <id>`), ends with the [handoff line](#the-handoff-line), and seeds the
session's `tk watch` cursor so no verdict is missed.
Finishing an already `ready-to-review` task only re-records the metadata. The changeset is frozen
only at close, never at finish.

#### The handoff line

The last line `tk finish` prints is ready to relay — an agent ends its message with it, unchanged:

```
done, tasks to review → [tk review tk-abc tk-def](http://localhost:21579/tasks/tk-abc?review=tk-abc,tk-def&ws=/path/to/workspace)
```

- **Cumulative per session.** It names every task the finishing session (`--session` / `TK_SESSION`,
  the stamped `agent_session`) has in `ready-to-review`, in finish order (`finished_at`), the one
  just finished included. A task approved, rejected or closed since drops out; so does one another
  session re-finished. Re-finishing a task moves it to the end.
- **The link** is `reviewLink` from `@tasks/domain`: one id → that task's web door
  (`/tasks/<id>`), several → the first task's view with the list as its review filter
  (`/tasks/<first>?review=a,b,c`). It carries `ws=` like every web link. Opening it redirects to the new app's task view (`/p/<key>/tasks/<first>?review=…`); old `/legacy/…` addresses redirect the same way. `tk web` is assumed
  running — the link is always printed, there is no plain-command fallback.
- **Across projects.** When the session's tasks span more than one project (found through the running
  daemon, which reads every registered workspace; without a daemon only the current project is
  seen), the line is qualified: `done, tasks to review → [tk review tk-a:t-1 tk-b:t-2](http://localhost:21579/p/tk-a/tasks/t-1?review=tk-a:t-1,tk-b:t-2)`
  (`<key>:<id>` per task, link in the project-key form of `tk review` below). One project keeps the plain form above.
- **The link text is the command** (`tk review <id> [<id>…]`), so the line still works copied as
  plain text.
- **Rendering.** The default — a pipe, an agent's shell, an unknown terminal — is the markdown line
  above, which chat UIs render as a link. When stdout is a terminal known to render OSC 8
  hyperlinks (iTerm2, WezTerm, kitty, Ghostty, VS Code, Windows Terminal, Konsole, VTE ≥ 0.50, …;
  not inside tmux/screen) the same text is printed as a real hyperlink instead:
  `done, tasks to review → tk review <ids>` with the command clickable. `FORCE_HYPERLINK=1` /
  `FORCE_HYPERLINK=0` forces either form.
- **`--json`** carries `handoff: { ids, command, web, markdown }` (absent only when the session has
  nothing in `ready-to-review`, which a successful finish never produces).

`tk changes <id>` does not print it — the line is a finish-time handoff, not part of the stat card.

Agents are told to end their message with this line, unchanged, in three places that say the same
thing: the tasks skill (`packages/cli/skills/tasks/SKILL.md`, step 5 “Hand over”), the `AGENTS.md`
block `tk onboard install` writes (`packages/cli/templates/agents/tk-section.md`, step 4) and
`tk prime`. Changing that shipped text makes skills and blocks installed by an earlier tk read
`stale` in `tk skill status` until they are re-installed.

### The review record

`tk show` (and every surface that shows a task: the human-output footer of `tk list`/`ready`/`query`/`children`/`search`/`blocked`/`stale`/`agent issues` when at least one task is listed, the TUI task view plus a footer line for the focused row/card/issue in the TUI list, kanban and detail pane, and the web task modal, board cards and list-view rows) carries the **review doors**: the TUI command `tk review <id>` and the web URL `<web base>/tasks/<id>?ws=<workspace>` (web base = the registered web runtime, else `http://localhost:21579`, the web server's default port; resolved by `resolveWebBase` in `@tasks/surface` from `<tasksDir>/runtime.json` without probing — one rule for the CLI and TUI; the TUI re-reads it on every board refresh; the web UI uses its own origin). `--json` list output carries no doors footer; `tk show --json` carries `review_doors`. `tk show` also renders:

- `agent <harness> · session <id> finished <time>`, from `tk finish --session <sid> [--harness <id>]` (or `TK_SESSION` / `TK_HARNESS`). The harness is looked up in the harness registry (`HARNESS_REGISTRY` in `packages/domain/src/review-record.ts`: omp is the first entry and the default; codex and cursor are registry entries too) — adding a harness type is a registry entry. The harness is always recorded as `metadata.agent_harness`, chosen by precedence: `--harness` > `TK_HARNESS` > detected from the harness session env > `omp` (the registry default). Detection reads each registry entry's `env` list (omp `PI_SESSION_ID`, codex `CODEX_THREAD_ID`, cursor `CURSOR_CONVERSATION_ID` / `CURSOR_AGENT`), so adding a harness and its detection is one entry; a non-default match wins over omp in nested shells. Older records finished with no harness still render as `omp`.
- `comments N · M open K ✓`: total comments, open and resolved review comments (read from `metadata.reviewThreads`, written by the TUI and web review alike; zero when absent). Each comment's stored status decides: `open` and `sent` count as open, `resolved` as ✓, `dismissed` settles without counting either way (legacy records with only `resolved: true` read as resolved). Once at least one comment exists and none is open or sent, the row reads `comments N · All resolved · K ✓`. The TUI task view and the web task modal use the same rule.
- `REVIEW (N) · M open · K ✓` (or `REVIEW (N) · All resolved`): one row per review comment, `○` open, `→` sent, `✓` resolved, `–` dismissed, followed by its location (`file:line`, `file:line-endLine`, `file`, or `evidence:<id>`), the author and the first line of the body (control characters stripped). Legacy Hunk comments appear here too, imported on read. The section is omitted when the task has no review comments.

### Who can reach tk web

`tk web` has no login, so it listens on `127.0.0.1` only: the UI and its API are reachable from this machine and nowhere else. Open it as `http://localhost:21579` (or `http://127.0.0.1:21579`; `http://[::1]:21579` is not served).

```bash
tk web                         # http://localhost:21579 (the app at /; `/legacy/…` redirects), this machine only
tk web --port 8080             # another port (TK_WEB_PORT, config webPort)
tk web --host 192.168.1.20     # serve one LAN address instead (TK_WEB_HOST, config webHost)
tk web --host 0.0.0.0          # serve every interface
```

`--host` is for the rare case of sharing a board on a trusted network. It prints a warning, because anyone who can reach that address can then read and change the workspace, write files in task worktrees and commit there. With a specific address the UI is opened under that address (`http://192.168.1.20:21579`) and no longer on localhost; with `0.0.0.0` it answers on localhost and on each of the machine's addresses. A hostname must be passed as `--host <name>` to be served under that name. The setting applies when the server starts: if one is already running, `tk web` repoints it and tells you its bind — `tk web stop`, then `tk web --host …`, to change it. `tk daemon status` shows the address the hosted server is bound to.

### Web links carry the workspace

`tk web` is one shared server that serves one workspace at a time, so every web link tk prints — the review doors, the stat card (`tk finish`, `tk changes`, `tk show`, the agent extension's cards), the TUI doors line and the web task modal's own `web` door — names the workspace it was printed in: `?ws=<absolute workspace root>` (percent-encoded except `/`; built by `webLink` in `@tasks/domain`, `WORKSPACE_PARAM = "ws"`). It composes with other query parameters (`/tasks/<id>/diff?file=a.ts&ws=…`). The one exception is the PR body `tk pr create` writes: it goes to the remote, so its stat card link is left bare rather than leak a local path.

Opening such a link makes tk web serve that workspace before the page loads, then shows the requested view — the same repoint as `tk web` or the workspace picker (`POST /api/open`: known-workspaces list, runtime registry row, watchers). The server answers with a `303` to the same URL without `ws` — `/` goes to the new app's `/p/<key>` (the project key is the registry's `<folder>-<6hex>`), task links and `/review` to the new app's `/p/<key>/tasks/<id>[/diff|/file]` and `/p/<key>/review`, `/list|board|graph|insights` to `/p/<key>/list|board|graph|insights`, and `/legacy/<x>` to `/<x>` first — so a reload never switches again. Because any web page can make a browser request localhost, the switch is guarded:

- The path must be a real tasks workspace — the check `POST /api/open` applies (a `.tasks` folder at or above it; a subdirectory resolves to its workspace). Anything else gets a `400` page, *Not a tasks workspace*, naming the path and the workspace still served; nothing switches.
- The switch only happens on a navigation the user started: the browser's `Sec-Fetch-Site` header is `none` (address bar, bookmark, a link opened from the terminal or another app) or `same-origin` (tk web itself). A link followed from another site — or from a browser that does not send the header — gets a confirmation page (*Switch tk web to another workspace?*, never framed) and nothing changes until **Switch workspace** is clicked; **Stay on …** opens the view on the current workspace.

The confirmation page's button, the workspace picker and `tk web` from another workspace all end in the same `POST /api/open`, which — like every state-changing request — is only accepted as JSON from tk web's own pages or from a client outside the browser (another site's request gets a `403`). tk web also answers only as `localhost`, `127.0.0.1` or `[::1]`; under any other host name every request is a `403`.

Links without `ws` work as before and open against whatever workspace is served. The older `/?path=<workspace>` deep link on the view routes (`/`, `/list`, `/board`, …) goes through the same guarded path.

`tk show --json` adds a `review_doors` object and a `review` object: `{ comments: [cards], counts }`, where each card carries `id`, `location`, `file`, `line`, `endLine`, `evidence`, `author`, `body`, `status` and `replies`, and `counts` carries `total`, `open`, `sent`, `resolved`, `dismissed`, `unresolved`, `label` and `allResolved`. It is the same shape the `comments.list` RPC verb returns.

### Changes and the stat card

Chat-facing output never carries a diff. `tk finish` (human and `--json`), `tk changes <id>` and `tk show` (when the branch is out of reach) report a task's changes as one **stat card**:

```
Changes · <id>  N commits · +A −D · F files  → <web base>/tasks/<id>/diff?ws=<workspace> · tk review <id>
```

The counts are commits, added and deleted lines, and files changed; the links open the changes view in the web (`/tasks/<id>/diff`) and the TUI (`tk review <id>`). `--json` carries `changes: { source, stale, at, stat: { commits, files, additions, deletions }, links: { tui, web } }` (`tk changes --json` returns `{ id, changes }`, `changes: null` when nothing is recorded; human output then reads `no changes recorded`).

The counts come from the first rung that answers (`resolveChanges` in `@tasks/surface`):

1. a **closed** task with a frozen snapshot → `snapshot` (no git calls);
2. a live derivation from the recorded branch and pinned base → `live`;
3. the **finish report** cache `metadata.report` → `report`, stale — the card adds `· stale — from finish report <at>`;
4. a frozen snapshot on a reopened task → `snapshot`, stale (`· frozen at close`);
5. nothing → `no changes recorded`.

`tk finish` stamps `metadata.report = { changes: { commits, files, additions, deletions }, head, at }` (counts only, never a patch or file list) so a host that cannot reach the branch — deleted, pruned, or on another machine — still shows the numbers. Finish still never freezes the changeset; only close does. `tk show` keeps its commit and file listing while the branch or snapshot answers; when neither does and a report exists, its `CHANGES` section shows the stale stat card and `--json` `changeset` is the counts-only `{ source: "report", stale: true, counts, commits, files }`.

### Review

```bash
tk work tk-abc     # worktree + branch tk/tk-abc, base pinned
tk review tk-abc   # open the task's diff review in the TUI

tk comments tk-abc                 # list review comments: REVIEW (n) · N open · K ✓
tk comments send tk-abc            # hand every open comment to the agent as one batch
tk comments resolve tk-abc <cid>   # ✓ done
tk comments dismiss tk-abc <cid>   # ✕ remove
tk comments reopen tk-abc <cid>    # back to open
```

`tk comments` works the review comments from a shell. Every review comment carries its location as data (a
file, `file:line`, a line range `file:line-end`, or `evidence:<id>`) and a status: open → sent → resolved /
dismissed (resolved and dismissed may reopen). `send` is explicit and batched: every open comment — or only the
comment ids named after the task id — becomes `sent` in one transaction and is printed as cards
`location · author · body`, with one `[review sent] N comments` summary comment added to the task; nothing is
sent per comment, and a send with nothing open writes nothing. The verb may also follow the task id
(`tk comments tk-abc send`, `tk comments tk-abc resolve <cid>`). An unknown comment id fails with
`comment not found: <cid>` before anything is written; `resolve`/`dismiss`/`reopen` take exactly one comment id.
Each move is logged in `metadata.reviewCommentLog` (actor and time) and surfaces as a `task.comment` event on
`tk watch`; an agent picks sent cards up with `tk watch <id> --until "type=task.comment"` (see
[Waiting for review](#waiting-for-review)). `--json` returns
`{ comments, counts }` for the list and the status moves and `{ sent, counts }` for `send`, matching the
`comments.list` / `comments.send` RPC verbs. Plain task comments (`tk comment <id> <body>`) are not review
comments: they stay on `tk show <id>` (`--json` `.comments`).

The review views drive the same loop on the same record. In the TUI diff view `x` marks the selected comment
✓ done, `D` ✕ removes (dismisses) it, the same key on a done/removed comment reopens it, and `S` sends every
open comment to the agent in one batch; the rail header reads `COMMENTS · N open · K ✓` or `All resolved`. The
web diff and artifact views (`tk web`) give every comment card its status pill (`open`, `→ sent`, `✓ resolved`,
`✕ dismissed`) and the same `✓ done` / `✕ remove` / `↺ reopen` buttons, show the same header, and carry one
`send to agent (N)` button (disabled when nothing is open) that sends the batch and lists the sent cards as
`location · author · body`. Displayed comment bodies drop the stored `[review <loc>]` / `[review reply]`
prefix. Sent comments still count as open until resolved or dismissed. The agent picks the batch up from the
event log with `tk watch` (below).

**Web task view (`tk web`, `/tasks/<id>`).** The web page mirrors the TUI task view with the same names. The
center column leads with the work: the title and status, the `worktree <path>` and `<branch> → <base>` chips
(the worktree chip and the WORKSPC `worktree` row show the short label, e.g. `.worktrees/<repo>-<id>`, with the
full absolute path on hover),
`◧ open diff`, the description, then the main column's own tabs `EVIDENCE · N | DIFF · N files | COMMENTS · N | MESSAGES · N`
(opening on Evidence), the verdict buttons, and the review doors. The right rail is tabbed `SESSIONS · CHANGES · WORKSPC ·
MINIMAP` (CHANGES by default) and refreshes live from the worktree. WORKSPC adds a `pr` row when the task has a PR
(`PR #<n> · <state>`, a link opening in a new tab) and two buttons: `commit` and `open pr`. `commit`
reveals an inline message field (Enter commits, Esc cancels; no browser dialog) and runs `git commit --all
--message=<msg>` in the task's recorded worktree: staged and tracked changes only, untracked files are never added,
hooks run, nothing is amended and nothing is pushed. It is refused with a clear message, and no commit, for an empty
message, a missing worktree (`no worktree for <id> — run tk work <id>`), a worktree that is the main checkout, a
worktree on a branch other than the task's, or nothing tracked to commit; a successful commit restamps the task's
`metadata.report` and toasts `✓ committed <sha7> on <id>`. `commit` is disabled with no worktree or a clean one.
`open pr` is `tk pr create <id>` (push, then create / adopt / refresh; `refresh pr` once a PR is open) and toasts
`✓ PR #<n> <state> — <url>`. A `ready-to-review` task shows `open diff`
and no start control (the palette lists `open diff <id>` instead of `start <id>`). At 860px and narrower the
rail stacks under the main column, and the worktree chip stays while the branch chip hides. A left `TASKS`
column sits between the app sidebar (List/Board/Graph/Insights/Review) and the work: the same working
tasks as the TUI (not `closed`, `archived` or `deferred`, board order, plus the shown task), a status dot and
title per row, the shown task highlighted. A click on a row, or `[` / `]` outside a text field (previous / next,
wrapping), switches the task view to that task in place, with no page load; switching closes an open diff
modal. The column is hidden at 1100px and narrower (unless a review filter is on, see below).

**Main-column tabs.** Each tab has its own URL, so reload, back and forward keep it: `/tasks/<id>` is Evidence,
`?tab=diff` and `?tab=comments` the other two; `t` cycles them (the browser keeps Tab for focus) and they are
plain links. These tabs belong to the main column; the rail keeps its own row.

- **Evidence:** one large image with a strip of the others under it (`h` / `l` or a click switch, wrapping; the
  shown image is `?evidence=<ev id>` in the URL). The caption carries the kind pill (`mock`, `before`, `after`)
  when the evidence was attached with `--kind`, the file name, `⤢ zoom` (the image viewer) and a `💬 N` count.
  Clicking the image focuses the comment box under it; Enter or `Comment` stores the comment in the task's one
  comment store at `evidence:<id>`, and the image's comments are listed above the box (a row opens the thread
  to reply, resolve or dismiss). Images, SVG included, are shown through `<img>` only. Evidence that is not an
  image shows as a `📎 name · mime` chip. A task with no evidence shows `⚠ no evidence on this task` in place
  of the image, and the tab label carries the `⚠`.
- **Diff:** the full diff in place, the same view as `/tasks/<id>/diff` (file list, line and file comments,
  `send to agent`, `edit`). Inside this tab the diff's own keys apply: `[` / `]` previous / next hunk (moving on
  to the previous / next file at the ends) and `l` toggles line numbers. The diff modal still opens over any
  tab, and its `⤢ full view` still opens the full diff page.
- **Comments:** the task's one comment store, every comment with where it was made (`path:line`, `path (file)`,
  `evidence:<id>`). A file row opens the file's artifact view; an evidence row shows that image in the Evidence
  tab.

**Verdict.** A task in `ready-to-review`, `approved` or `rejected` shows `✓ approve` and `✕ reject` under the
tabs. Each sets the task's status (`approved` / `rejected`) through the same status write as every other move,
on that task only.

**Review filter (`?review=<id>,<id>,…`).** A review link (`tk review a b c --web`) opens the task view with the
bundle as a filter on the `TASKS` column. The column head reads `REVIEW · N | ALL · M`, on Review by default:
only the bundle's tasks, in the link's order, with `X approved · Y rejected · Z left` under the head. `ALL`
shows every working task and hides the tallies. In both positions a bundle task carries `◆`, plus `✓` or `✕`
once it has a verdict and `⚠` when it has no evidence. `[` / `]` walk the list as shown. With a bundle, the
button reads `✓ approve → next` and approving moves to the next bundle task still without a verdict (wrapping
past the end; it stays put when none is left); rejecting stays on the task. A `closed` task counts as approved.
In-app links keep the `review` parameter, so the filter survives opening the full diff, a file or another task;
the sidebar views drop it. With a bundle the column stays visible at 1100px and narrower, as a strip above the
task. Without `?review=` the column and `[` / `]` behave as before.

**Web navigation.** Every screen has a URL: `/list`, `/board`, `/graph`, `/insights` (keys `1`–`4`; `/` is the
board), `/review` (`5`) lands on the selected — else first — reviewable task's `/tasks/<id>/diff`, and the task
modal opened from a list row, board card or insights row is `?task=<id>` on top of the current view (closing it
steps back in history), so reload, back and forward always show what was on screen. Each list row and the task
modal carry two real links — `❐ task` (`/tasks/<id>`) and `± review` (`/tasks/<id>/diff`, dimmed until the task
has a branch and a base); board cards link the same two; the task view adds `± review page` beside `◧ open diff`;
and the review, file and evidence pages head with a breadcrumb `tasks › <id> › review` whose first two crumbs
link back to the list and the task view (the sidebar is never the only way back). The sidebar hides and shows
with the `☰` button, `\` or `⌘B` (`hide sidebar` in the palette); the choice is remembered. At 900px and
narrower it is a drawer over the content, closed by default (a nav click or a click on the content closes it),
and the top bar drops the workspace path and the button labels so a half-screen window stays usable.

- **Diff modal:** `◧ open diff`, a CHANGES file row, a click on the already-selected CHANGES tab, or a MINIMAP
  bar (at its hunk) opens that file's diff in a modal over the task view, with the URL unchanged. Click a line
  to comment on it, or use `＋ comment on this file`. `⤢ full view` opens `/tasks/<id>/diff?file=<path>`, and
  `esc close` (or Esc) returns to the task view as it was.
- **Evidence is not in the diff:** the full diff view and the modal render no evidence; images live in the task
  view's Evidence tab, and their comments are stored at `evidence:<id>`.
- **Artifact view** (`/tasks/<id>/file`): a changed file (`view file` in the diff, or a file row in the Comments
  tab) opens as its own commentable view. The header reads `<id> / <path>` with a mode tag and
  `N open · K ✓`; the right panel lists the artifact's comments with `＋ comment on file` for a whole-file
  comment. Three modes, as in the TUI:
  - `CODE` (`?path=<file>`): the file as highlighted code; click a line to comment at `path:line`.
  - `DOC` (`?path=<doc>.md`): the markdown rendered as a document, one block per paragraph, list, heading or
    fence, each with a `＋` gutter that comments on the block's line range (`path:3-4`). Raw HTML in the doc is
    shown as text and only `http(s)`, `mailto`, `#` and relative links are kept.
  - `EVIDENCE` (`?evidence=<ev id>`): the image (or a name · mime chip), its comments, and a composer that
    stores comments at `evidence:<id>`.

Every web comment lands on the same task record as the TUI's: `tk comments <id>` and `tk show <id>` REVIEW.

**Live web board.** The web page does not poll: it listens on the server's `/ws` socket, which carries
one task frame per line appended to the served workspace's event log, whoever wrote it (a terminal `tk`,
the TUI, an agent, or the page itself). Each burst of frames refreshes the board, the list, an open task
modal and the task view on screen once (100ms debounce), and a reconnect after a dropped stream refreshes
once to catch up; the sidebar dot turns red while the socket is down. Review moments show a toast:
`<id> ready for review`, `<id> approved`, `<id> rejected`, `<id> · <author>: <comment>` for a note,
`<id> · review comment at <location>` for a new review comment, and `<id> · N review comments sent` for a sent
batch. Every registered project's events arrive tagged with its key.

### All-projects listings

`tk list`, `tk ready`, `tk search` and `tk blocked` take `--all-projects` (`-A`; `--all` already means all statuses on
`tk list`). The CLI asks the daemon (starting it if needed) to run the read verb on every registered workspace
(rpc.md, "Cross-workspace fan-out") and flattens the answer with `mergeFanoutLists` (most recently updated first); the
CLI holds no merging logic. It works from any directory. The existing filters still apply (`--status` and shorthands,
`--parent --assignee --type --priority --label --sprint --archived --limit`; `ready` applies them to the merged rows).
Without the flag nothing changes.

```
$ tk list -A --open
○ tasks-1a2b3c:tasks-met2 ● P2 1.7 CLI: listing across all projects
○ other-9f8e7d:ot-12 ● P2 fix the thing
Total: 2 issues across 2 projects
```

Every row is named by its qualified id, so it pastes into any id-taking command (`tk show other-9f8e7d:ot-12`).
`--json` prints `{ "items": [...], "skipped": [...] }`: each item is the usual issue JSON plus `project: { key, path }`
and `qualifiedId`; `skipped` lists projects the daemon could not read (`{ key, path, error }`). `--markdown` prints the
same value with each id shown qualified. A skipped project also prints one dim warning line on stderr; it never fails
the listing.

`tk review` takes zero, one or many task ids:

```bash
tk review tk-abc                  # one task: its diff review in the TUI (tk://diff/tk-abc)
tk review tk-abc tk-def tk-ghi    # a review bundle: the task view on tk-abc, the TASKS column filtered to the three
tk review                         # no ids: every task in ready-to-review
tk review tk-abc tk-def --web     # the same review in the browser instead of the TUI
tk review tk-abc tk-def --json    # print the resolved review, open nothing
```

A **review bundle** is nothing but that ordered list of ids: nothing is stored, and verdicts stay per task.
Duplicate ids are dropped (the first occurrence keeps its place), and an id that names no task fails the command
with every unknown id listed (`unknown task ids: tk-nope, tk-zzz`). With no ids the bundle is every task in
`ready-to-review`; when there is none, tk prints `No tasks in ready-to-review — nothing to review.` and opens
nothing. That no-ids meaning is a provisional default and may change.

**Across projects.** Ids may be qualified (`<key>:<id>`, keys from `tk workspaces`) and mixed freely with plain ids
(plain = the current project); the order is kept. When they all belong to one project the command behaves exactly as
above (plain ids, today's links). When they span projects, tk checks every task through the daemon and prints one link
in the project-key form the new web app understands, without `ws=`:

```bash
tk review tasks-1a2b3c:tk-abc other-9f8e7d:ot-12 --web
# http://localhost:21579/p/tasks-1a2b3c/tasks/tk-abc?review=tasks-1a2b3c:tk-abc,other-9f8e7d:ot-12
```

There is no TUI door for a cross-project list (the TUI shows one project), so tk prints the link, or opens it with
`--web`; `--json` carries `{ ids (qualified), source, web, tui: null }`. The new app opens a cross-project bundle in full (the TASKS column and `/review` follow
the bundle across projects); the app is the only web page.

The list travels to both surfaces as one parameter, `review=<id>,<id>,…` (ids in order, comma-separated):

| surface | one id | several ids |
|---|---|---|
| TUI deep link | `tk://diff/<id>` | `tk://task?review=<id>,<id>,…` — the task view, opened on the first id |
| web URL | `<web base>/tasks/<id>?ws=<workspace>` | `<web base>/tasks/<first id>?review=<id>,<id>,…&ws=<workspace>` |

Both are built in `packages/domain/src/review-record.ts` (`reviewTarget`, `reviewLink`; `parseReviewParam` reads
the value back). `--web` hands the web URL to the system browser (`open` on macOS, `xdg-open` elsewhere) and
prints it; it does not start `tk web`. `--json` prints
`{ "ids": […], "source": "ids" | "ready-to-review", "web": <url|null>, "tui": <tk:// link|null> }` and opens
nothing, with or without `--web`. The web page applies the list as the review filter on the task view's `TASKS` column (see
"Review filter" under the web task view); the TUI carries it in its `reviewFilter` state and opens on the first task.
The filter's pure rules — `reviewQueue`, `reviewTally`, `reviewTallyLine`, `reviewVerdictOf`, `nextToReview` — live
beside the link builders in `packages/domain/src/review-record.ts` for both surfaces.

`tk review <id>` opens tk's own diff component (`packages/review`, vendored from Hunk and rendered with
OpenTUI) over the task's tk-derived diff — the task worktree's working tree against the pinned base, resolved
through `@tasks/git`. The session is live, editable and commentable:

- **Live:** the diff re-derives as commits and edits land in the worktree (vendored watch controller, debounced);
  there is no refresh key, and the selected file is kept by path. While the watcher runs, the page shows
  `watching worktree — re-derives as commits land ●`; a branchless or errored review shows no such line.
- **Editable:** `]` selects a hunk and `e` edits it inline (`ctrl+s` save, `esc` cancel); the save writes the
  worktree file, path-guarded to stay inside the worktree.
- **Commentable:** `c` comments on the selected file/hunk, `R` replies, `E` edits the last comment, `x` marks
  the selected comment ✓ done and `D` ✕ removes it (dismissed; either key on a resolved/dismissed comment
  reopens it), and `S` sends every open comment to the agent in one batch (rows flip to `→ sent`) — all on the
  task record, which `tk show <id>` prints in its `REVIEW` section. The notes rail is headed
  `COMMENTS · N open · K ✓` over all of the task's comments (`All resolved` once none is open or sent), with
  `S send N to agent` while open comments wait; each row shows its status (`open`, `→ sent`, `✓ resolved`,
  `✕ dismissed`).
- **Branch-scoped:** a task with no branch shows `no branch yet — run tk work <id>`; the workspace is never diffed.

Keys (hunk's own):

| key | action |
|---|---|
| `]` / `[` | next / previous hunk in the selected file |
| `.` / `,` | next / previous changed file (clamped) |
| `1` / `2` | unified / split layout |
| `g` / `G` | first / last hunk |
| `c` | note (comment) on the selected file/hunk |
| `R` | reply to the selected thread |
| `E` | edit the selected thread's last note |
| `e` | edit the selected hunk inline |
| `x` | ✓ done (resolve) / reopen the selected comment |
| `D` | ✕ remove (dismiss) / reopen the selected comment |
| `S` | send every open comment to the agent (one batch) |
| `J` / `K` | next / previous thread |
| `s` | hide / show the files pane |
| `l` | hide / show line numbers |
| `z` | expand / restore context for the whole diff (re-derived with `--unified=25`) |
| `/` | search files: select the next changed file whose path contains the query |
| `v` | start / end a hunk-range selection at the selected hunk (`]`/`[` extend it; `esc` clears it) |
| `y` | copy the selected hunks (else the selected hunk, else the file patch) through OSC 52 |
| `a` | hide / show the notes (thread) rail |
| `i` | enter the **line cursor** (below); `m` marks the file viewed, `C` a note on the whole file, `N` a note on the whole change |
| `t` | cycle the diff theme |
| `q` | quit |
| `?` | help |

Where tk's TUI differs from hunk: `z` expands context for the whole diff, not one hunk (the vendored view has no
per-hunk gap expansion). `v`/`y` select whole hunks until `i` starts the line cursor (below). `a` toggles the notes
rail, because tk has no separate agent-rationale notes. `t` cycles the bundled themes and has no selector popup.
`/` is file search, which hunk leaves unbound in the review view. Live refreshes and inline edit saves keep the
expanded context. `y` needs a terminal that accepts OSC 52 clipboard writes; otherwise it toasts
`clipboard unavailable`.

**Line cursor and notes on diff lines (`i`).** Plannotator TUI's diff review (`plannotator-tui-review`: `patch.rs`,
`annotation.rs`, `export.rs`), in tk's TUI. `i` (or a click, or a mouse drag over rows) puts a cursor on a line of the
file's diff, on a *side*: the new side (added and context lines) or the old side (deleted and context lines). In
unified the cursor row is tinted; in split the half under the cursor is. While it is on, these keys take over (the
rest of the diff keys, `]`/`[`, `.`/`,`, `1`/`2`, `z`, `/`, `t`, `s`, `l`, `o`, `e`, `S`, still work):

| key | action |
|---|---|
| `j` / `k`, `↓` / `↑` | next / previous line on the cursor's side (`ctrl+d` / `ctrl+u`: ten lines; `g` / `G`: first / last) |
| `h` / `l` | flip to the other side (the nearest line that has it; an added line flips to the line it replaced) |
| `]` / `[` | first line of the next / previous hunk |
| `v` | start / end a line selection (motions extend it); `V` selects the hunk's lines on this side; a mouse drag selects too |
| `a` / `c` / `d` | **looks good** / **comment** (asks for text) / **delete** (mark for removal) on the selection, or the cursor line |
| `y` | copy the selected lines (OSC 52) |
| `x` | remove the notes on the selected lines |
| `E` / `R` | send the new diff notes / resend all (`review.send`; the plugin wakes the agent) |
| `A` | hide / show the notes rail |
| `esc` | clear the selection, then leave the line cursor |

A selection is the lines of one side from its start to the cursor: `src/a.ts:3-4 new` or `:3 old`. The status line says
`· 2 lines new 3–4`. Each note is a review thread on the task (the same record `tk comments` and the web diff read)
placed at the file, the line range and the side (`side`), with a quote anchor: the selected lines' text and two lines
of context on each side. A note whose lines changed is found again by its quote (moved, or `outdated` and kept).
`C` makes a note on the whole file (thread at the file, no line) and `N` one on the whole change (placement
`tk:change`, listed in every file's rail as "whole change"); `m` marks the file viewed (`viewed 2/7` in the status line,
kept for the session). The Claude Code plugin delivers them to the agent session that finished the task as
Plannotator's code-review feedback:

````
# Code Review Feedback

**Diff:** the changes of tk-bzd

## Global comments

Two PRs please

## src/a.ts

### Lines 3-4 (new)
why rewrite this?

**Highlighted text:**
```
NEW_C;
const a4 = 4;
```

### Line 3 (old)
I don't want this.

**Remove this:**
```
OLD_C;
```
````

(`### File Comment` leads a file's section for a whole-file note; a `looks good` note keeps its `Looks good.` text.
Plannotator's closing "treat the findings as unverified" paragraph is left out: the delivery prompt carries tk's own
next steps.)

`j` / `k` (step the hunk selection) and `p` (split) stay as tk aliases. There is no `r` refresh key: hunk binds
`r` to refresh, but the review re-renders live, so `r` is unbound. In the diff view `1`, `2` and
`g` and `i` belong to the review, not the shell's view switches; `3`, `4` and `b` still switch views. In the
artifact view only `g` (first line or block) is taken; every other view key switches as usual. `o` in the full
diff view opens the selected file (or evidence entry) in the artifact view.

Reviewer line/file comments and their resolve state are written straight to the task record
(`metadata.reviewThreads`) by the TUI and the web UI alike; there is no separate `hunk` binary to install and no
sync step. Comments imported earlier by the removed Hunk sync command are carried into review threads
automatically the first time the task's review is read.

### Task messages

An agent asks the person a decision on a task instead of guessing or asking in chat, then ends its turn; the person answers when they can, and the answer comes back to that agent session (with the [Claude Code plugin](/integrations/#claude-code-plugin-review-wake), as its next prompt). This is Plannotator's Inbox loop, attached to tasks.

```bash
# agent: one :::question block per decision (body as args, --body, or stdin)
tk ask tk-abc --session "$CLAUDE_CODE_SESSION_ID" <<'EOF'
:::question
Which queue should failed webhook deliveries retry on?

Retries share the jobs queue, so one slow endpoint delays every job.

Stopped: the retry worker cannot start until this is settled

- [ ] The existing jobs queue - no new infrastructure
- [ ] A dedicated retries queue - isolates slow retries

Recommended: A dedicated retries queue
:::
EOF
tk say tk-abc --session "$CLAUDE_CODE_SESSION_ID" "The migration is done; numbers are in evidence:ev-1"

# person
tk messages                  # open questions in this project (--all: plain messages too)
tk messages -A               # across every registered project, rows as <key>:<id>
tk messages tk-abc           # one task's messages with state (open / answered / closed)
tk answer tk-abc m-mwr6yj9z-kqc1bi --pick q1=2 --note "go ahead"
```

- `:::question` picks one choice, `:::question-multi` any number, `:::question-text` takes free text. Choices are `- [ ] label — why`; `Recommended: <label>`, `Stopped: <why>` (you cannot go on) and `Holds up: <work>` are optional lines. `--attach <file>` (repeatable) stores files as evidence on the task. `tk ask` refuses a body with no question block; `tk say` sends plain text.
- The session is `--session`, else `TK_SESSION`, else `CLAUDE_CODE_SESSION_ID`; `tk ask`/`tk say` refuse to send without one, since the answer is routed to it.
- `tk answer <id> <thread>`: `--pick <key>=<choice>` (repeatable; a choice is its label, its number or a unique prefix; several on a multi question), `--text <key>=<text>` (free text, or "Other" on a choice question), `--note <text>`; with one question the `<key>=` may be left out. One reply answers any number of the questions; unanswered ones are listed as such to the agent.
- Storage, verbs (`message.send|list|answer|inbox`) and the delivery: [RPC API → Task messages](/rpc/#task-messages).

**In the browser: the Inbox.** `tk web` → Inbox (key `6`, `/inbox`) lists, across every registered project, the tasks an agent wrote on and the tasks waiting for review, grouped as Plannotator's Inbox: *Stopped on you*, *Holding up work*, *Waiting on you*, *New since you looked*, *Ready to review*, *Sent*, *Quiet*. Each row shows the project, task id, title, who asked, age, an unread dot and the open-question count. The project filter narrows to one project (`/p/<key>/inbox` starts on it). Opening a row shows the agent's message with each question as a card (choices, the Recommended choice, Stopped / Holds up, Other with free text, Add note, Skip, Accept recommended), the earlier replies, and one reply box: **Send** (or ⌘↵) answers every card plus your note in one reply, delivered to the asking session like `tk answer`. A ready-to-review row opens the Review screen. `j`/`k` move, `u` marks unread; read state is kept in the browser. The same conversation shows on the task page (Comments tab → Messages). Updates arrive live from every project.

### Waiting for review

Every committed `tk` write (CLI, TUI, web, daemon, agent extension) appends one line per change to
`.tasks/events.jsonl`: `{ seq, host, ts, task, type, actor, session?, data }`, with a gap-free `seq`. The types
are `task.created`, `task.status` (approvals are `to: approved|rejected`; `tk finish` adds `session`),
`task.owner`, `task.comment` (plain notes and every review-comment move, one line per sent card),
`task.evidence`, `task.worktree`, `task.pr` (the recorded PR changed), `task.report` (the stat-card counts
changed), `task.update`, `task.deleted` and `run.changed` — the full `data` table is in
[RPC API](#rpc) under `events.subscribe`. There is no daemon in the loop: `tk watch` reads the file and
sleeps on it until it grows.

```bash
tk watch tk-abc --until "status=approved|rejected"     # block until the verdict; prints it, exit 0
tk watch tk-abc --until "type=task.comment" --timeout 2h
tk watch --drain                                       # everything since my cursor (session start)
tk watch --follow "owner=me,type=task.comment" --json  # stream NDJSON until Ctrl-C / SIGTERM / stdin closes
```

- **Query:** comma = AND, `|` = alternatives. Keys: `task=`, `status=` (a `task.status` line's `to`),
  `type=` (legacy `issue.*` names are accepted), `actor=`, `owner=` (`me` = you), and the bare word `mine`
  (owned by or assigned to you). Positional ids add `task=<id>|<id>`.
- **Modes:** `--until` prints the first match and exits 0, or exits **124** after `--timeout` (default
  `30m`; `90s`, `2h` and plain ms work too) with `no matching event within <t>`. `--drain` prints every match
  past the cursor and exits. `--follow` streams matches as they append. Pick one; with none, `tk watch` keeps
  the NDJSON frame protocol (`ready`/`event`/`error` frames, `--kinds/--ids/--label/--interval/--after`) that
  the pi/omp extension uses.
- **Cursors:** each subscriber keeps its own read position in `.tasks/cursors.json`, so any number of
  watchers run at once and an offline one drains the whole gap later. The name is `--as <name>`, else
  `session:$TK_SESSION`, else `cli:<actor>`. A fresh subscriber starts at seq 0 for `--until`/`--drain` and
  at the log end for `--follow`; `--from <seq>` overrides, `--peek` reads without moving the cursor.
- **No missed verdicts:** `tk finish <id> --session <sid>` seeds cursor `session:<sid>` at its own finish
  line, so a comment or approval made before the agent's first `tk watch` is still delivered. An `--until`
  with `status=` and task ids first checks the tasks themselves: a task already in a listed status returns
  at once (a `task.status` line with `data.current: true`), and an approval from an earlier round does not
  match once the task has moved on.
- Output is one line per event (`#<seq> <hh:mm:ss> <task> <type> <summary>`); `--json` prints the raw log
  line. An unknown task id exits 1 with `issue not found: <id>`, a bad query with `invalid watch query: …`.

### Pull requests

A task has at most one PR, recorded as `metadata.pr = { number, url, state }`. It is managed by explicit verbs that call the GitHub CLI (`gh`); tk never polls GitHub.

```bash
tk pr create <id>   # push tk/<id> to origin, open the PR (base = default branch) and record it
tk pr sync <id>     # one `gh pr view`; updates the recorded state (open → merged/closed)
tk pr merge <id>    # gh pr merge <n> --merge (or --squash / --rebase); branch kept, then tk close <id>
tk pr close <id>    # gh pr close <n>; branch and worktree kept
tk pr <id>          # the recorded PR from the local mirror (also `tk pr show <id>`); no gh call
```

- `tk pr create` needs a worked task (`tk work <id>`). It pushes first; a failed push stops before any gh call. It is idempotent: a recorded open PR is refreshed (`(already open)`), an open PR already on GitHub for the branch is adopted, and only otherwise is `gh pr create --head <branch> --base <default>` run. The title is the task title (`--title` overrides) and the body is `tk: <id>`, the first paragraph of the description and the stat card (`--body` overrides) — never a diff. A record whose PR is `closed` or `merged` refuses: one PR per task.
- `tk pr merge <id> [--merge|--squash|--rebase]` (default `--merge`; more than one fails with `pick one of --merge, --squash, --rebase`) and `tk pr close <id>` first run `gh pr view` (gh is the remote truth), then the mutating gh call only when the remote state differs from the target, then one more `gh pr view`, and record the result. Merging an already merged PR or closing an already closed one is a no-op that still syncs once and reports the state. Closing a merged PR or merging a closed one refuses. Neither passes `--delete-branch` or `--admin`, and neither touches the branch, the worktree or the task status: merge does not close the task (human output ends `next: tk close <id>`), and `tk close` prunes the worktree and `tk/<id>` once the branch is merged. Without a recorded PR both fail with `no PR on <id> — run tk pr create <id>`.
- The handoff card: `tk finish` prints, under the stat card, the recorded PR (`PR #7 · open · <url>`) or, when there is none, `next: tk pr create <id>`; `tk finish --json` carries `pr` (the record or `null`) next to `changes`. `tk changes <id>` also prints the PR line when one is recorded (no hint). Both read the local mirror only and never run gh — run `tk pr sync <id>` for a fresh state.
- `--json`: create/sync/close/merge return `{ id, op, pr }` (`op` is `create`, `adopt`, `refresh`, `sync`, `close` or `merge`); `tk pr <id> --json` returns `{ id, pr }` (`pr: null` when none, human output `no PR — run tk pr create <id>`).
- Both writing verbs restamp `metadata.report` (the stat-card cache) when the branch is reachable.
- Errors: a missing gh prints `gh not found — install GitHub CLI (https://cli.github.com) or set TK_GH`; a failing gh prints `gh <subcommand> failed: <first stderr line>`. Nothing is written on failure. `TK_GH` points tk at another gh binary (tests use a fake).

### Terminal UI

`tk tui` launches a full terminal UI (OpenTUI + React, alternate screen, mouse-aware):

```bash
tk tui                  # discover workspace from cwd like the CLI
tk tui /path/to/ws      # or point it at a workspace
```

Five views (`1`–`5`; `b`, `g`, `i`, `I` also jump to Board, Graph, Insights, Inbox) on a persistent nav rail with live counts (`\` hides and shows the rail — every view gets the
columns back; `⇤ hide rail` on the rail and `hide nav rail` in the palette do the same), and a statusbar. A task's
own pages — the task view, the artifact view, the annotator and the diff — are not rail entries: they open from the highlighted
task (`t` task view, `v` diff, `o` artifact; the `❐ task` / `± diff` doors under the list, board and detail are
clickable) and `esc` returns to the list:

| View | Key | What it shows |
|------|-----|---------------|
| List | `1` | filter chips (`all/ready/open/wip/review/closed/mine`), glyph+priority rows, right-aligned ages, detail pane |
| Board | `2` | kanban columns (Open / In Progress / Review / Closed, Parked when non-empty), `h/l/j/k` movement, in-place status moves (`s/r/o/d`) |
| Graph | `3` | dependency tree centered on selection, `▲ BLOCKED BY` / `▼ BLOCKS` sections, `(cycle)` markers |
| Insights | `4` | ready picks, blocked panel with unblock-gain, critical chain, cycles / DAG health |
| Inbox | `5` / `I` | what agents wrote and what waits for review, across every registered project (`tk://inbox`), grouped like the web Inbox: *Stopped on you*, *Holding up work*, *Waiting on you*, *New since you looked*, *Ready to review*, *Sent*, *Quiet* (collapsed, `Q` shows it); rows: unread `●` · project · id · title · who asked · age · `N?` open questions · Stopped / Holds up. `j/k` move, `↵` opens the thread of a message row (the agent's message, each question as a card, earlier replies) or the task view of a Ready to review row (another project's task: a toast gives the `tk-tui <path>` command), `p` project picker, `a` all projects, `u` mark unread, `Q` Quiet; starts on the project the TUI was started in; live from the daemon's cross-project stream. **In a thread** (also the task view's Messages tab): `j/k` choice, `J/K` card, `space` pick (radio on a single question, checkbox on a multi one), `o` Other (free text; a text question's answer), `s` skip, `r` accept recommended, `n` the card's note, `m` the reply note, `S` or Ctrl+`↵` sends one reply with every answer plus the note (the card notes fold in as `Q2 note: …`), `esc` back; read marks in `<state dir>/tui-inbox-seen.json` — design in Architecture, "TUI Inbox Path" |
| Task | `t` | the task view (`tk://task`): a `TASKS` column of working tasks on the left (the review filter of `tk review <id> <id> …` lives there), the work in the center under the tabs Evidence · Diff · Comments, a tabbed rail on the right — see below |
| Artifact | `o` | one artifact of the task opened as a file (`tk://artifact`): code or evidence, with line and whole-file comments; a markdown file opens in the annotator — see below |
| Annotator | `a` (task view) | the task's description or a markdown file of its worktree with real selection and notes (`tk://annotate/<id>[?file=<path>]`, `tk-tui annotate <file\|task>`) — see **Annotator** below |
| Diff | `v` | the full diff review of the selected task (`tk://diff/<id>`, what `tk review <id>` opens) — see [Review](#review) |

**Task view (`t`).** The center column leads with the work: the title, a meta line (`<id> · <status> · @<assignee> · <priority>`), a chips row `[ worktree <path> ]  [ <branch> → <base> ]` (the path relative to the workspace root when under it; `[ no worktree — tk work <id> ]` before `tk work`), the primary action `◧ v open diff` (`V` diff modal, `c` comment), the first four lines of the description (`… +N more lines` counts the rest), then the main column's own tab row `EVIDENCE · N │ DIFF · N files │ COMMENTS · N` — see **Main-column tabs** below — the verdict row `A ✓ approve → next · X ✕ reject`, a key hint line for the active tab, and the review doors. The right rail is tabbed `SESSIONS │ CHANGES │ WORKSPC │ MINIMAP` — a second tab row, separate from the main column's (`shift+tab` next rail tab, `j`/`k` row, `↵` opens the diff modal on the CHANGES file or MINIMAP hunk): SESSIONS lists the task's agent runs and `tk finish` session (`STATUS  SESSION  UPD`); CHANGES is the worktree's live change tree, a row ending in `●` while it still needs review (no thread, or an open/sent one), and it re-renders when the worktree changes (the panel shows `live from the worktree ●` while the watch runs); WORKSPC shows `branch`, `worktree`, `host`, `state N dirty | clean` and `pr  PR #<n> · <state>` (`—` before a PR), with the hint `[C] commit  [P] open pr`: on the WORKSPC tab `C` opens a `commit <id>` composer and commits the worktree's tracked + staged changes with that message (the same commit as the web `commit` button, below), and `P` runs `tk pr create <id>` in-process (`✓ PR #<n> <state> — <url>` in the status line; gh / git errors shown verbatim); on the other tabs `C` and `P` do nothing; MINIMAP draws one `█` bar per hunk, sized against the largest hunk, green when it mostly adds and red when it mostly deletes. A left `TASKS` column sits between the VIEWS nav and the center column: it lists the working tasks (every board task that is not `closed`, `archived` or `deferred`, in board order, plus the shown task), one `●` status dot and title per row, the shown task highlighted with the `▎` band. `[` / `]` step to the previous / next task of the column (wrapping) and a click on a row opens that task; the whole view follows it (header, chips, tabs, rail, review session), the main column goes back to its Evidence tab and the rail tab and cursors reset. When the worktree and branch chips do not fit side by side, the branch chip wraps to its own line. Below 130 columns the TASKS column is hidden; below 100 columns the rail is hidden and the chips row keeps only the worktree chip. The task view has no start-work key. In the list, `t` opens the highlighted task's task view and `v` its diff (the doors line under the list is clickable: `❐ task` / `± diff`); on a `ready-to-review` task the detail footer offers `v:open diff` instead of `s:start`, and `s` only toasts `ready-to-review — v opens the diff`. The board task modal and the `:` command palette follow the same rule: on a `ready-to-review` task the modal footer reads `v open diff · r/o status` (`v` opens the diff, `s` only toasts) and the palette lists `open diff [v]` instead of `start (in progress)`.

Task view keys at a glance:

| key | action |
|---|---|
| `tab` | next main-column tab: Evidence → Diff → Comments → Messages (a click on a tab selects it) |
| `shift+tab` | next rail tab (SESSIONS · CHANGES · WORKSPC · MINIMAP) |
| `h` / `l` | previous / next evidence image (Evidence tab, wrapping) |
| `c` | Evidence tab: comment on the image shown (`evidence:<id>`); Comments tab, or a task with no evidence: comment on the task |
| `A` / `X` | approve the task and move to the next one waiting in the TASKS list / reject it (stays on the task) |
| `F` | flip the TASKS column between `Review` and `All` (only with a review bundle) |
| `[` / `]` | previous / next task in the TASKS column (Evidence and Comments tabs) |
| `v` / `V` | open the full diff (Evidence and Comments tabs) / the diff modal at the first file that needs review (every tab) |
| `J` / `K`, `o` | select an ARTIFACTS row, open it in the artifact view (Evidence tab) |
| `j` / `k`, `↵` | move in the rail, open the diff modal on that file / hunk (`o` opens a CHANGES file as an artifact) |
| `C` / `P` (WORKSPC tab) | commit the worktree's tracked changes / `tk pr create <id>` |
| `a` | annotate the task's description (Evidence and Comments tabs) — see **Annotator** |

On the **Diff tab** the diff's own keys win over the task view's: `]` / `[` step hunks (not tasks), `.` / `,` files, `1` / `2` unified / split (not the List / Board views), `l` line numbers, `j` / `k` hunks (the rail rows move with `↑` / `↓` there), `c` a note on the hunk, `v` / `y` select and copy hunks, `o` the file as an artifact, `s` / `a` / `t` / `z` / `/` as in the full diff view. `tab`, `shift+tab`, `A`, `X`, `F` and `V` keep their task-view meaning on every tab.

**Main-column tabs.** `EVIDENCE │ DIFF │ COMMENTS │ MESSAGES`, each with its count; every task opens on Evidence and `tab` cycles them. **Messages** is the task's conversation with the agent: its messages, each question as a card, the earlier replies and one Send (keys under the Inbox row below).

- **Evidence** shows one large image — the task's evidence blob under the cursor, fitted to the rows the terminal has left — followed by its caption row `▣ evidence:<id> · <name> · 💬 N`, a line with its kind (`mock` / `before` / `after`, when `tk attach --kind` set one) and mime type, and a strip of all the task's evidence `h ‹ before a.png │ after b.png › l  1 / 2` with the current entry highlighted (`…` marks entries that do not fit). `h` / `l` move through them. `c` comments on the image shown; the comment is stored at `evidence:<id>` and its first line appears under the strip. A task with no evidence shows `⚠ no evidence on this task` and the `tk attach` command in place of the image. Images paint as in the artifact view: kitty graphics when the terminal advertises them, half blocks on any other TTY, the caption row alone off a TTY; SVG is rasterized first, and with no rasterizer the row reads `<name> (image/svg+xml; no SVG rasterizer — …)`. Under the strip, `ARTIFACTS — evidence on the task` keeps the typed counts (`N src · N edit · N new · N other`) and the `IN CHANGES` / `UNREFERENCED` groups (each row ends in `● N` open comments or `—`; `J`/`K` select a row, `o` opens it in the artifact view).
- **Diff** is the full diff in place: the same workbench and keys as the full diff view (`v`), drawn in the main column. Its header shows `<branch> ← <base> · +a −d`; the file list and the notes rail appear only when the column leaves the diff body at least 60 cells, otherwise a `file i/n · <path>` line names the selected file (`\` hides the VIEWS nav for more room). The diff modal (`V`, or `↵` in the rail) still opens over it, and its `f` still expands to the full diff view.
- **Comments** lists every comment of the task from its one store: each review thread as `<status> author: first line → <location>` (a file, `file:line`, or `evidence:<id>`; replies indented under `↳`), then plain task comments as `author: first line → task`. `c` adds a task comment.

**Review filter (`tk review <id> <id> …`).** Opening the TUI with several ids sets a review bundle, and the TASKS column gains a filter row `▸Review N │ All M` (`F` or a click flips it; it starts on Review). On **Review** the column lists only the bundle's tasks, in the order given on the command line (whatever their status), under a tallies line `✓ a · ✗ r · n left`. On **All** it lists every working task again, with the bundle's tasks marked `◆`, and the tallies line is hidden. A bundle task shows its verdict (`✓` approved, `✗` rejected) and `⚠` when it has no evidence attached. `[` / `]` walk whichever list is showing. `A` sets the task's status to `approved` and opens the next task in the list that still waits for a verdict (under Review: not yet approved, rejected or closed; otherwise: the next `ready-to-review` task); when none is left the view stays where it is. `X` sets `rejected` and stays. Both are plain status changes on the task record, the same as `tk update <id> --status approved`. Below 130 columns, where the TASKS column is hidden, one line above the tabs stands in for it: `REVIEW i/n · ✓ a · ✗ r · n left · [ ] task · F all`. Without a bundle the column is the plain working-tasks list and `F` does nothing.

**Diff modal and evidence.** `↵` on a CHANGES file row (or a MINIMAP bar) opens the diff in a modal over the task view at that file (and hunk); `↵` on a directory row, or `V`, opens it at the first file that still needs review. The task view stays drawn behind it. The header reads `<id> / <path> [M] +a −d` with `f ⤢ full view · esc close`; the body is that file's diff with its comment threads below. `j`/`k` move hunks, `c` comments on the selected hunk's line, `C` on the whole file (no line); both land on the task record (`tk show <id>` REVIEW). `f` closes the modal and opens the full diff view on the same file and hunk; `esc` returns to the task view with the rail tab and cursor unchanged. Hunk editing (`e`) and `x`/`D`/`S` stay full-page only (and work on the task view's Diff tab). Evidence is not part of the diff: the full diff view and the modal walk the changed files only (`]` and `.` stop at the last file), and evidence images render in the task view's Evidence tab (and, one at a time, in the artifact view). An entry there renders as an inline image when the terminal can paint one (`inlineImageMode` from `@tasks/terminal-image`: kitty graphics when the renderer advertises them, half blocks on any other TTY), always followed by the caption row `▣ evidence:<id> · <name> · 💬 N`; off a TTY only the caption row renders. SVG evidence (`image/svg+xml`, e.g. UI mocks) is rasterized to PNG first — by `rsvg-convert` (librsvg) when installed, else `sips` on macOS — and then paints like any bitmap, here and in `tk show` on an inline-image terminal (kitty, Ghostty, iTerm2, WezTerm, VS Code, mintty); with no rasterizer the entry reads `<name> (image/svg+xml; no SVG rasterizer — install librsvg (rsvg-convert), or open it in tk web)`, and on a terminal without inline images `tk show` prints `(image/svg+xml; terminal lacks inline-image support)` under the name. The web review shows SVG evidence as an `<img>` (its markup is never inlined, so scripts inside it do not run). `c` on the Evidence tab comments at `evidence:<id>`, which lists on the Comments tab, in `tk comments <id>` and in `tk show <id>` REVIEW.

**Artifact view (`o`).** Any artifact of the task opens as a file, separate from the diff: `o` on an ARTIFACTS row in the task view, `o` on a CHANGES file row after moving the rail cursor with `j`/`k`, or `o` on the selected file in the full diff view (or on the Diff tab). The header reads `<id> / <path>` with the artifact's `N OPEN · K ✓` count and a mode tag; the right panel, `COMMENTS · …`, lists every comment on the artifact (whole-file first, then by line). Three modes:

- `CODE`: the whole file as numbered lines (`12 │ …`) with a cursor (`j`/`k`, `g`/`G`). `c` comments on the cursor line (`path:line`), `C` on the whole file (`path`). Line comments render inline under their line (`▸ author: body · open`).
- `.md` / `.markdown` files open in the **Annotator** (below) instead of a read-only view.
- `EVIDENCE`: the image (when the terminal can paint one) and its `▣ evidence:<id> · <name> · 💬 N` row; `c` / `C` comment at `evidence:<id>`.

Every comment lands on the task record (`tk show <id>` REVIEW, `tk comments <id>`). Files are read from the task worktree (the workspace root when the task has none) through the same path guard as hunk edits: a path that escapes the root, absolute or through a symlink, shows `refused: outside the worktree` and nothing is read; a missing file shows `not in the worktree: <path>`, and files over 2 MB are not rendered. `esc` returns to the task view. With no artifact chosen (`tk://artifact`), it shows the review's selected file.

**Agents open it: `tk annotate <file|task> [--gate] --session <sid>`.** An agent that wants a document or a plan reviewed runs this and ends its turn; the annotator opens in a split beside it (cmux first, then herdr, tmux, else the command is printed) without taking focus, and the notes or the decision arrive as the agent's next prompt (see [Integrations](/integrations/)). With `--gate` the annotator header offers `Approve (A)` beside send (`E`): `A` approves (unsent notes ride along as `# Approved with Notes`, the task becomes `approved`), `E` sends the notes and finishes, `q` dismisses and sends nothing. Scripts add `--json`, `--require-approval` and `--result-file <path>` (Plannotator's contract).

**Annotator (`a` on the task view, `o` on a markdown artifact).** Plannotator TUI's document annotating, in tk's TUI. It opens the task's description (`a`), a markdown file of the task's worktree (`o` on a `.md` artifact or CHANGES row), a deep link `tk://annotate/<id>` / `tk://annotate/<id>?file=<path>`, or from a shell: `tk-tui annotate <task-id>`, `tk-tui annotate <file>` (a file inside a task's worktree annotates for that task), `tk-tui annotate <file> --task <id>` (any other file; its notes land on that task). The document is drawn block by block — headings without `#`, emphasis and code without their markers, bullets, a `▎` bar beside quotes, fenced code beside a `▐` bar with its language at the top right, tables with `│` columns — and every screen cell knows the source character it shows, so a selection is exact across wrapped rows and stays on its text when the terminal is resized. A terminal pane's text annotates too: `tk-tui annotate --terminal [--surface <ref>] [--lines N] --task <id>` captures it read-only (cmux `read-screen`, herdr `pane read`, or tmux `capture-pane`, chosen by `CMUX_*` / `HERDR_ENV` / `TMUX`; `--backend` forces one) and opens it as one code block; its notes land on the task (`tk:terminal:<ref>:<timestamp>`) and go to the agent with `E`.

| key | action |
|---|---|
| `j` / `k`, `g` / `G`, `ctrl+d` / `ctrl+u` | focus the next / previous block (`▌`), the first / last, half a page |
| `a` / `c` / `d` | on the focused block: looks good / comment / delete |
| `x` | clear the focused block's notes |
| `v`, then `h` `j` `k` `l` `w` `b` `e` `0` `$` | select from the cursor (the block's start, or where `i` / `h` / `l` put it) and extend |
| `V` | select whole rows |
| mouse drag | select; a click focuses the block under it; the wheel scrolls |
| `Enter` | the toolbar for the selection: `a` looks good · `c` comment · `d` delete · `y` copy · `esc` (the four keys also work straight from `v`) |
| comment box | `Enter` saves · `Shift+Enter`, `Alt+Enter` or `Ctrl+J` new line · `esc` cancels |
| `/`, `n` / `N` | search the text as shown (plain, smart case, across wraps), next / previous match |
| `z` | hide / show the notes rail; `tab` walks it: `j` / `k`, `Enter` go to the note, `e` edit, `x` remove |
| `E` / `R` | send new and edited notes / resend all of them |
| `esc` / `q` | step back (search, selection, cursor), then back to the task view |

Each note is a review comment on the task (`tk comments <id>`, the web's Comments) placed at the file (`tk:description` for the description) and its line range, carrying a quote anchor: the selected source text, 32 characters of context on each side, its byte range and the document's git blob sha. When the document changes, notes are found again by their quote; a note whose text is gone is shown `⚠ outdated` in the rail and kept (it is still sent). The rail lists notes in reading order with their kind (`✎` comment, `✓` looks good, `✗` delete), line, quote and text, `● new` until sent and `✓ sent` after; editing a sent note makes it new again. `E` is `review.send` for the new ones (`R` reopens and sends all): the Claude Code plugin delivers them to the agent session that finished the task as numbered feedback, in Plannotator's shape:

````
# Annotations on docs/plan.md

## Annotation 1 (line 3)
Comment on: "login page"
> Which page?

## Annotation 2 (line 5)
Remove this:
```
Drop the `legacy` path.
```
> I don't want this.
````

**The agent's last reply (`tk-tui annotate --last`).** Plannotator TUI's `last`: the annotator on what the agent just said, read from its own transcript, so you can quote its words back to it. `tk-tui annotate --last --session <sid>` opens that Claude Code session's newest assistant text (`~/.claude/projects/<project-dir>/<sid>.jsonl`, or `$CLAUDE_CONFIG_DIR`; chunks of one message are joined, tool and sub-agent lines are skipped); without `--session` a picker lists the 25 newest sessions of this project and its task worktrees (session, age, task, first words; `j`/`k`, `↵`), and the palette's "annotate the agent's last reply" opens the same picker from inside the TUI (`tk://annotate/<id|_>?last=<session|->`). The notes land on `--task <id>`, else on the task that session most recently finished (`tk finish --session`; the picker shows it, and a session that has finished none needs `--task`). They are ordinary review threads placed at `tk:reply:<session>:<message uuid>`, so `E` / `R` send them as usual, but to the session the reply came from even when another session finished the task. That session gets them as its next prompt: "These notes are about your last reply", then `# Annotations on your last reply` with the numbered quotes above. Claude Code only for now.

Global surfaces: `:` command palette (fuzzy-filtered commands with keycaps), `/` search,
`n` new issue, `?` key reference, `ctrl+c`/`ctrl+q` quit. Confirmation prompts take
`↵`/`y` to accept, `n`/esc to cancel. Selection ↔ detail stays in sync, edits
go through the same surface as the CLI, and the board tails `.tasks/events.jsonl`, so a change from any process (CLI, web, agent) re-renders it within about a second and review moments (`<id> ready for review`, `approved`, `rejected`, new or sent review comments) show as status-bar toasts — see [TUI Board Path](#tui-board-path).

### File attachments

Issues can carry file-path attachments — references, not copies. Paths resolve
against the current directory and are stored workspace-relative, so
`tk create "x" --attach foo.yaml` attaches the repo-root `foo.yaml`. Attachments
can carry metadata: inline `--attach 'docs/plan.md={"kind":"plan"}'` (repeatable)
or a trailing `--attach-metadata kind=input,k2=v2` applying to the last path.
`tk update <id> --attach <path>` and `--detach <path>` work ad hoc; attaching an
existing path replaces its metadata.
`--plan <path>` (on `create`/`update`) sets the issue's plan through the same
system — it attaches the file with `kind: "plan"` metadata and replaces any
prior plan attachment, leaving other attachments untouched.

#### Evidence blobs

`tk attach <id> --evidence <path>...` copies file bytes into the workspace
(`.tasks/attachments/` or the configured `attachments.store`) instead of
recording a path: each entry becomes `{ kind: "evidence", id: "ev-…", name,
mime, size, sha256 }`, with the mime sniffed from the file name. Every path
after `--evidence` is ingested — `--evidence a.svg b.svg c.svg` and repeated
`--evidence a.svg --evidence b.svg` both attach all of them — and the
confirmation counts them (`✓ Attached 3 evidence files to <id> — …`). The batch
is all-or-nothing: if any path is not a readable file, or two paths share a file
name, nothing is stored and the error names the offending paths. Re-attaching a
name already on the task replaces that entry in place (same `ev-` id, new
bytes).

Generated content needs no file on disk: `--evidence -` reads stdin, and
`--name <file name>` (required with `-`) names it — the name sets the mime and
is the slug identity, so piping again under the same name replaces in place:

```bash
cat mock.svg | tk attach tk-abc --evidence - --name mock.svg
render-report | tk attach tk-abc --evidence after.txt - --name report.md   # files and stdin mix
```

`-` may appear once; `--name` without `-` is an error, as are empty stdin, a
terminal on stdin, and a name with a directory part. Agents on MCP / RPC use
the `issue.attachEvidence` verb (`{ id, name, content, encoding?, kind? }`; see the
RPC verb table).

`--kind mock|before|after` says what the evidence shows, so a review can tell a
mock from a before-shot from an after-shot (and pair before with after):

```bash
tk attach tk-abc --evidence before.png --kind before
tk attach tk-abc --evidence after.png after-dark.png --kind after     # one kind for every blob of the call
cat mock.svg | tk attach tk-abc --evidence - --name mock.svg --kind mock
```

The kind is optional and belongs to evidence only (`--kind` on a path attachment
is an error). Any other value fails before anything is stored and lists the valid
ones: `unknown evidence kind "sketch"; valid kinds: mock, before, after`.
Re-attaching a name with a different `--kind` updates the kind in place;
re-attaching it without `--kind` keeps the kind it had (detach and attach again
to drop a kind). `tk show` prints it after the entry —
`after.png (ev-a1b2c3, 4.2 kB) · after` — and the web review payload
(`review.get` over `/api/rpc`) carries it as `evidence[].kind` (`null` when untagged).
It is stored as `metadata.evidence_kind` on the blob attachment entry (the
entry's own `kind` field stays `evidence` / `inline`), so it needs no schema
migration and round-trips every storage backend and the JSONL export.

Comments reference evidence as `evidence:<id>`; `tk detach <id>
<name|id>` removes the entry and its bytes.

### Agent skill

tk ships an LLM-facing skill — the authoritative machine docs for every op and
flag (ops table, attachment/plan semantics, JSON contracts). The skill ships
with the binary and is printed or installed from the CLI, so guidance never
drifts from the binary. It is one of the surfaces that carry the workflow
contract; see [Agent injection — the workflow contract](#agent-injection--the-workflow-contract):

```bash
tk skill                     # print the full SKILL.md
tk skill --json              # { path, skill } for programmatic loading
tk skill path                # a file holding the skill (source checkout: the shipped file; release binary: extracted to the user cache dir)
tk skill --install ~/.pi/agent/skills   # copy the skill into an agent skills dir
tk skill install --tool claude          # copy into .claude/skills (--global: ~/.claude/skills)
tk skill status              # every skill and AGENTS.md-block install: state, version, fix command
```

An installed copy is stamped with the tk version that wrote it. `tk skill install`
says `installed 0.7.1`, `updated 0.7.0 → 0.7.1`, or `already current (0.7.1)`;
`tk doctor` and `tk prime` point out a stale install. See
[Version stamp and staleness](#version-stamp-and-staleness).

### Storage backend

The backend is a `.tasks/config.json` property, resolved once per workspace — no command reads a runtime `--backend` flag; the only place `--backend` exists is `tk init`, as a convenience for writing the config instead of hand-editing it:

```bash
tk init                                          # storage.backend: "file" (default)
tk init --backend sqlite [--filename <name>]     # storage.backend: "sqlite"
tk init --backend postgres [--url-env <VAR>]     # storage.backend: "postgres"
tk init --help                                   # full flag reference and examples
```

Each of those writes into `.tasks/config.json`:

```json
{ "prefix": "tk", "storage": { "backend": "file" } }
```

`storage.backend` is one of:

| Backend | Config | Notes |
|---|---|---|
| `file` | `{ "backend": "file" }` | Default. One JSON file per issue under `.tasks/issues/`, see below. |
| `sqlite` | `{ "backend": "sqlite", "filename"?: string }` | `filename` is relative to `.tasks/`, defaults to `tasks.db`. |
| `postgres` | `{ "backend": "postgres", "urlEnv"?: string, "url"?: string }` | Connects via env var indirection by default (`urlEnv`, default name `TASKS_DATABASE_URL`) so connection strings never need to live in committed config. `url` is a literal fallback, discouraged for anything with credentials — `tk init` has no `--url` flag on purpose, to avoid connection strings landing in shell history. |

Switching backends on an existing workspace: use `tk switch-backend <file|sqlite|postgres>` (see `tk switch-backend --help`). It reads every issue from the current backend, writes them all into the target, and only then flips `storage.backend` in `.tasks/config.json` — the old backend's data is never deleted automatically, so verify with `tk doctor`/`tk list` before cleaning it up by hand. `--dry-run` reports what would move without writing anything. A workspace with an existing `.tasks/tasks.db` but no `storage` key is treated as `sqlite` (inferred from disk, not silently defaulted to `file`), so upgrading `tk` never orphans pre-existing data; every workspace `tk init` creates from here on writes an explicit `storage.backend`.

`tk export`/`tk import` also move data between backends manually (and between two entirely separate workspaces) using the same beads-compatible JSONL format: `tk -C <source> export | tk -C <target> import`. `switch-backend` is exactly that sequence, wrapped into one step that also updates the target workspace's own config.

`tk where` reports the resolved backend and location without opening a connection; `tk doctor` opens it and reports health.

#### File backend layout

The file adapter (the default backend) stores each issue as an individual JSON file:

```
.tasks/
├── meta.json                 # { "backend": "file", "version": null, "prefix": "tk" }
├── issues/
│   ├── tk-a3f2dd.json        # one file per issue (wire format)
│   └── tk-c7e1ab.json
└── history/
    ├── tk-a3f2dd.jsonl       # append-only audit log
    └── tk-c7e1ab.jsonl
```

Git-friendly: per-issue diffs, no binary DB files, merge conflicts scoped to individual issues.

### Migration from beads

`tk migrate` imports a beads workspace into `.tasks/`:

```bash
tk migrate                       # import via `bd export --all` (default)
tk migrate --dry-run --json      # report what would be imported, write nothing
tk migrate --source jsonl        # read .beads/issues.jsonl instead of invoking bd
tk migrate --on-conflict skip    # skip (default) | overwrite | fail
tk migrate --bd /path/to/bd      # pin the beads executable
```

The source workspace is never renamed, moved, or modified, so `bd` keeps
working against `.beads/` after migration. Beads stores issues in an embedded
database that only `bd` can read — `.beads/issues.jsonl` is a passive
export that is usually empty — so `bd export` is the default source and an
empty JSONL is reported as an error rather than a successful empty migration.

Migration runs in a single transaction: either every issue lands or none does.
Issues are ordered parent-first so parent links resolve regardless of export
order, and non-issue beads records (memories, infra beads, templates, gates)
are *carried* — reported rather than rejected, so one memory cannot abort the
run. `tk migrate` is idempotent; re-running skips issues already present.

The JSON report accounts for every record read:

| Field | Meaning |
| `imported` / `skipped` / `overwritten` | issue outcomes |
| `carried` | non-issue records, by line and type |
| `rejected` | undecodable records, with line and field |
| `detached_parents` | parent links dropped because the parent is absent |
| `cycles` | parent cycles broken to stay persistable |

If an older `tk` already renamed `.beads/` to `.tasks/`, `tk` detects the
moved beads database and tells you how to restore it before migrating.

### Sprints

A sprint is a focus bucket: at most one sprint is `active` per workspace, and
`tk list` can be scoped to it. Sprints are first-class records (`.tasks/sprints/`
on the file backend, a `sprints` table elsewhere) and survive export/import.

```bash
tk sprint start "Week 34"     # Create + activate; completes any active sprint
tk sprint start "Week 35" --carry   # ...moving its unfinished issues into the new sprint
tk sprint add <id>            # Move an issue into the active sprint
tk sprint remove <id>         # Move an issue back to the backlog
tk sprint move <id> <slug>    # Move an issue into a named sprint (any status)
tk sprint close               # Complete the active sprint; issues return to the backlog
tk sprint list                # Active focus first, then completed sprints
tk list --sprint active       # Scope: active | current | backlog | none | <slug>
```

Restarting a sprint enforces the single-active invariant in one transaction:
the previous focus is marked `completed` (stamping `completed_at`) and its
issues drop to the backlog unless `--carry` moves them forward.

### Archive (icebox)

Archiving hides work from default views without deleting it — "start from
zero" while keeping everything for reference:

```bash
tk archive <id>               # Hide: status → archived, prior status kept in metadata.archivedFrom
tk unarchive <id>             # Restore to the status it had when archived
tk list --archived            # Show only the icebox
tk list --all                 # Everything, archived included
```

Default `tk list`, `tk ready`, and the TUI/Web boards all exclude archived
issues; `tk ready` never surfaces them regardless. The TUI has an `icebox`
tab (`!` toggles sprint membership on a card); the extension exposes
`archive`/`unarchive` and `sprint-*` ops on the `tasks` tool.

### Agents and runs

Agents are a registry — who can be dispatched on issues — with runs as the
execution record of that dispatch. Agents are first-class records like sprints
(`.tasks/agents/` on the file backend, an `agents` table elsewhere); runs
persist alongside them. Agents are never deleted, only archived:

```bash
tk agent create <name> --description ... --owner ... --runtime ... \
    --access ... --mode ... --instructions ... \
    --skill <s> --env k=v          # repeatable; status starts offline
tk agent list [--archived] [--status online|idle|offline]
tk agent get <id>                # alias: tk agent show
tk agent update <id> [--description ... --instructions ...]  # ≥1 flag required
tk agent archive <id>            # stamps archivedAt (status → offline); idempotent
tk agent unarchive <id>          # clears archivedAt; idempotent
tk agent copy <id> --name <new-name>   # duplicate with a fresh slug
tk agent issues <id>             # issues assigned to the agent
```

Every dispatched execution is a run: `<issueId>-run-<n>`, queued before it
starts, carrying its message log and token/cost usage. Runs are driven by
issue status moves — claiming an issue (`in_progress`) queues a run,
`ready-to-review` moves it `in_review`, rejection marks it `failed`, archiving
cancels it, closing marks it `done` — so the ledger stays true even for runs
driven by outside tools:

```bash
tk runs                          # newest first; --issue <id> or --state <s> to filter
tk run show <id>                 # full record incl. messages and usage
tk run cancel <id>               # only queued|running runs; stamps closedAt
tk run rerun <id>                # fresh queued run for the same issue (manual trigger)
tk run message <id> <text>       # append a log message (--stdin to pipe; terminal runs reject)
```

A run is "active" only while `queued|running` — the states that may still
change on their own. The extension receives a `run.changed` watch event
(`kinds: run.changed`) so sessions can react to run lifecycle transitions.

Watch children (`tk watch`) self-register as runtimes in `.tasks/runtime.json`
and heartbeat on every poll tick, so `tk runtime list` shows what is actually
alive. A deferred issue whose `--defer-until` has passed is undefered by the
watch tick and — when it has an assigned agent — gets a queued run with
trigger `wakeup` (once per expiry):

```bash
tk runtime list                  # live watch children + their heartbeat ages
tk runtime activity [n]          # recent runtime events (starts, wakeups)
tk daemon status                 # daemon ping + hosted web URL (start|stop|restart to manage)
tk inbox                         # runs awaiting attention, unread first
tk inbox read <runId>            # mark a run's inbox entry read (also: archive; --all to include)
```

Parallel sessions also share physical things the worktree can't isolate — a
simulator, a dev port, a seeded database. Resource leases coordinate those:

```bash
tk lease acquire ios-sim --purpose "verify accounts screen" --ttl 900
tk lease list                    # who holds what, time remaining
tk lease renew ios-sim           # extend your hold by another TTL
tk lease release ios-sim         # drop your hold early
tk lease acquire port:19006 --task tk-wszk   # tie a hold to an issue
```

Holds are advisory: a second `acquire` on the same name fails with the
holder's identity and time left (`--wait <ms>` queues instead), and an expired
hold vanishes on its own — a crashed session can never deadlock a resource.

#### Walkthrough: the agent-dispatch loop

The registry above is the setup; this is the daily loop. In a scratch
workspace (or your own):

```bash
# 1. Register the agents that can be dispatched
tk agent create scout --runtime claude --access project \
    --instructions "Investigate, then report findings via run messages"
tk agent create builder --runtime claude --access project

# 2. Put an agent on an issue — the assignment is what runs record
#    (`tk q` creates and prints just the new id)
ID=$(tk q "Fix flaky sqlite test"); tk assign $ID scout

# 3. Work the issue by moving its status; runs follow automatically
tk update $ID --status in_progress          # → run $ID-run-1 queued
tk runs --issue $ID                         # watch the ledger fill in
tk run message $ID-run-1 "repro confirmed, poking storage adapter"
tk update $ID --status ready-to-review      # → run in_review
tk run message $ID-run-1 --stdin < driver-progress.log  # pipe a driver's log in
tk update $ID --status closed               # → run done

# 4. Audit the ledger — it outlives the work and stays tool-agnostic
tk run show $ID-run-1                       # full record: trigger, messages, usage
tk runs --state in_review                   # everything awaiting review
```

Each run records who (agent), why (trigger: `status-move`, `manual`,
`wakeup`), and what happened (message log + token/cost usage) — no matter
whether you flipped the status or an external tool did. Keep `tk watch`
running in a pane: it registers itself as a live runtime (`tk runtime list`),
fires wakeups for expired `--defer-until` deadlines on assigned issues, and
feeds `run.changed` events to the extension. Anything an agent leaves in
`in_review` surfaces in `tk inbox` until you `tk inbox read <runId>` — that
is your review queue.

## Agent extension (pi / omp)

The repo ships as an installable extension for [pi](https://github.com/earendil-works/pi-coding-agent) and omp, exposing the full tk surface as LLM tools plus live change notifications.

### Install

```bash
omp install github:NSXBet/tasks
```

omp (and pi) resolve the repo, read the `pi`/`omp` manifest keys in the root
`package.json` — pointing at `packages/pi-extention/src/index.ts` and the
`packages/pi-extention/skills/*/SKILL.md` skill — and copy the plugin into
`~/.omp/plugins/`. `#ref` pins a branch, tag, or commit
(`github:NSXBet/tasks#v1.2.0`).

To install from a local checkout instead (symlinked, live for edits):

```bash
omp install /path/to/tasks/packages/pi-extention
```

Both hosts run TypeScript directly (omp is a Bun binary; pi loads `.ts`
extensions via jiti under node), so there is no build step and no committed
bundles. The extension sources `@tasks/surface` as a workspace dep.

### Tools

| Tool | Purpose |
|---|---|
| `tasks` | Full tk surface through one `op`-parameterized tool: `create`, `quick`, `show`, `list`, `ready`, `blocked`, `update`, `close`, `reopen`, `defer`, `undefer`, `claim`, `assign`, `priority`, `label-add`, `label-rm`, `note`, `comment`, `comments`, `dep-add`, `dep-rm`, `dep-list`, `link`, `rename`, `delete`, `duplicate`, `supersede`, `todo`, `todo-done`, `search`, `query`, `history`, `counts`, `stats`, `tree`, `graph`, `duplicates`, `lint`, `children`, `epic`, `attach`, `detach`, `sprint-list`, `sprint-start`, `sprint-close`, `sprint-add`, `sprint-remove`, `sprint-move`, `archive`, `unarchive`, `runtime-list`, `runtime-activity`, `inbox`, `inbox-read`, `inbox-archive`, `changes` (the counts-only stat card, never a diff). Returns JSON. |
| `tasks_ready` | The unblocked backlog — call when about to run out of work. |
| `tasks_wait` | Block until a matching event lands on the event log — the in-session `tk watch --until` (`query`, optional `ids`, `timeoutMs`). |
| `tasks_watch_start` | Start a watcher that notifies the session on each matching log line. Filter with `kinds` (`task.created`, `task.status`, `task.comment`, `task.owner`, `task.update`, `task.evidence`, `task.worktree`, `task.pr`, `task.report`, `task.deleted`, `run.changed`; legacy `issue.*` names accepted), `ids`, `label`, `intervalMs`. |
| `tasks_watch_status` | Active watchers with seq watermark and last event. |
| `tasks_watch_stop` | Stop one watcher (by id) or all. |

### Inbox and watching for changes

Review comments and verdicts on the session's own tasks arrive **without any tool call**: on
`session_start` the extension opens an inbox that tails `.tasks/events.jsonl` and steers one
follow-up message per task into the session (a sent review batch, a comment from someone else,
`approved` / `rejected`, a PR change), each ending in the next command to run. The followed tasks,
message formats, the `📬 while you were away` brief and `TK_INBOX=off` are described in
[Integrations](#agent-hosts-pi--omp).

For anything else, `tasks_watch_start` subscribes to arbitrary kinds:

```
tasks_watch_start { "kinds": ["task.created", "task.status"], "ids": ["tk-abc"] }
```

- Watchers tail the event log in-process (no board polling); `TK_EVENTS=daemon` routes them through the `tkd` socket instead.
- Notifications arrive via `sendUserMessage(text, { deliverAs: "followUp" })` — identical primitive on pi and omp.
- Keep subscriptions narrow (`kinds` + optional `ids`/`label`); a watcher on every update is noise.
- Watchers die with the session; stop them explicitly with `tasks_watch_stop` when done.
- The same stream is available in a terminal: `tk watch --kinds task.created`.

A widget bubble above the editor lists active watchers, their uptime, and the
last event per watcher (hidden while no watchers run).

### Commands

| Command | Purpose |
|---|---|
| `/tasks` | Print current tasks — open issues in this workspace (id, title, assignee). |
| `/tasks watch` | Show active task watchers — count, name, last event, seq watermark. |

Agents drive everything through the tools; the commands are human-facing
health checks in the composer.

### Skill

Installing the extension injects the `tasks` skill, which teaches agents the
task → review workflow (work in `tk work`, finish with `tk finish`, wait with
`tasks_wait` / the inbox) plus tools-over-shell and watcher etiquette. It loads
through the same manifest mechanism as the extension bundle; no separate
configuration. See [Agent injection — the workflow contract](#agent-injection--the-workflow-contract).

## Credits

Inspired by [beads](https://github.com/steveyegge/beads) by Steve Yegge. Restructured as a multi-adapter TypeScript library with pluggable storage.
