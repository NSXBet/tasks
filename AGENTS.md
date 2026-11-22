# Agent Instructions

This project uses **tk** (tasks) for issue tracking. Run `tk prime` for full workflow context.

## Quick Reference

```bash
tk ready              # Find available work
tk show <id>          # View issue details
tk update <id> --claim  # Claim work atomically
tk close <id>         # Complete work
```

## Non-Interactive Shell Commands

**ALWAYS use non-interactive flags** with file operations to avoid hanging on confirmation prompts.

Shell commands like `cp`, `mv`, and `rm` may be aliased to include `-i` (interactive) mode on some systems, causing the agent to hang indefinitely waiting for y/n input.

**Use these forms instead:**
```bash
# Force overwrite without prompting
cp -f source dest           # NOT: cp source dest
mv -f source dest           # NOT: mv source dest
rm -f file                  # NOT: rm file

# For recursive operations
rm -rf directory            # NOT: rm -r directory
cp -rf source dest          # NOT: cp -r source dest
```

**Other commands that may prompt:**
- `scp` - use `-o BatchMode=yes` for non-interactive
- `ssh` - use `-o BatchMode=yes` to fail instead of prompting
- `apt-get` - use `-y` flag
- `brew` - use `HOMEBREW_NO_AUTO_UPDATE=1` env var

## Documentation

The repo ships docs (`docs/` — Astro site, source in `docs/src/content/docs/`). **Update docs in the same change as the code** — every behavioral or API change to a documented area must land with its doc edit:

| doc | covers |
|---|---|
| `overview.md` | what tk is, CLI quick start |
| `architecture.md` | layers, packages, data flow |
| `structure.md` | repo layout |
| `stack.md` | toolchain, dependencies |
| `conventions.md` | code conventions |
| `testing.md` | test practices |
| `integrations.md` | external integrations (beads, pi/omp, hooks) |
| `rpc.md` | wire protocol, verb table, daemon (`@tasks/rpc`, `@tasks/daemon`) |

- `rpc.md` is generated-by-hand from `packages/rpc/src/verbs.ts` (the single source of truth) — when adding/changing a verb, error code, or protocol version, update it and bump `VERBS_VERSION`/`PROTOCOL_VERSION` per `packages/rpc/src/protocol.ts`.
- Validate doc changes: `cd docs && bun run build` must complete.
- New public surface (command, verb, flag, config key) with no doc home yet → add a section to the closest doc, don't defer.

## Tasks Issue Tracker

This project uses **tk (tasks)** for issue tracking. Run `tk prime` to see full workflow context and commands.

### Quick Reference

```bash
tk ready              # Find available work
tk show <id>          # View issue details
tk update <id> --claim  # Claim work
tk close <id>         # Complete work
```

### Rules

- Use `tk` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `tk prime` for detailed command reference and session close protocol
- Use `tk remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.tasks/issues.jsonl` is a passive export. See https://github.com/gastownhall/tasks/blob/main/docs/SYNC_CONCEPTS.md for details and anti-patterns.

## Agent Context Profiles

The managed Tasks block is task-tracking guidance, not permission to override repository, user, or orchestrator instructions.

- **Conservative (default)**: Use `tk` for task tracking. Do not run git commits, git pushes, or Dolt remote sync unless explicitly asked. At handoff, report changed files, validation, and suggested next commands.
- **Minimal**: Keep tool instruction files as pointers to `tk prime`; use the same conservative git policy unless active instructions say otherwise.
- **Team-maintainer**: Only when the repository explicitly opts in, agents may close tasks, run quality gates, commit, and push as part of session close. A current "do not commit" or "do not push" instruction still wins.

## Session Completion

This protocol applies when ending a Tasks implementation workflow. It is subordinate to explicit user, repository, and orchestrator instructions.

1. **File issues for remaining work** - Create tasks for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **Handle git/sync by active profile**:
   ```bash
   # Conservative/minimal/default: report status and proposed commands; wait for approval.
   git status

   # Team-maintainer opt-in only, unless current instructions forbid it:
   git pull --rebase
   git push
   git status
   ```
5. **Hand off** - Summarize changes, validation, issue status, and any blocked sync/commit/push step

**Critical rules:**
- Explicit user or orchestrator instructions override this Tasks block.
- Do not commit or push without clear authority from the active profile or the current user request.
- If a required sync or push is blocked, stop and report the exact command and error.


## Tasks Issue Tracker (Codex)

Use Tasks (`tk`) for durable task tracking in repositories that include it. Use the `tasks` skill at `.agents/skills/tasks/SKILL.md` (project install) or `~/.agents/skills/tasks/SKILL.md` (global install) for Tasks workflow guidance, then use the `tk` CLI for issue operations.

### Quick Reference

```bash
tk ready                # Find available work
tk show <id>            # View issue details
tk update <id> --claim  # Claim work
tk close <id>           # Complete work
tk prime                # Refresh Tasks context
```

### Rules

- Use `tk` for all task tracking; do not create markdown TODO lists.
- Run `tk prime` when Tasks context is missing or stale. Codex 0.129.0+ can load Tasks context automatically through native hooks; use `/hooks` to inspect or toggle them.
- Keep persistent project memory in Tasks via `tk remember`; do not create ad hoc memory files.

<!-- BEGIN TK INTEGRATION v:0.7.1 hash:65d5bbb8 -->
## Tasks Issue Tracker

This project uses **tk (Tasks)** for ALL task tracking — do NOT use markdown TODO lists, TodoWrite, or other trackers. Run `tk prime` for full workflow context.

### The loop — task → review

| status | who moves it | how |
|---|---|---|
| open | creator | `tk create "Change bg to blue"` — the title seeds the branch name |
| in-progress | agent | `tk work <id>` — claims, opens the work env (worktree + branch), and records both on the task |
| ready-to-review | agent | `tk finish <id> --session <sid>` — the single completion path into review |
| approved → closed | reviewer | `tk close <id> --reason "<report>"` |
| rejected | reviewer | comments land on the record; the loop restarts at `tk work <id>` |

**The contract: work in `tk work <id>` and commit there; finish with `tk finish <id> --session <sid>`; never mark done — the recorded worktree, branch, and derived diff are the evidence; wait for the verdict with `tk watch <id> --until "status=approved|rejected"`; review with `tk review <id>` and `tk comments <id>`.**

1. **Create** the task first: `tk create "title"` (or `tk q "title"` to capture and print only the id). One issue per deliverable; `--parent` for subtasks of an epic, `tk dep add <id> <blocker>` for blockers.
2. **Claim, then isolate.** `tk work <id>` claims the task and opens a worktree + branch (shared `.tasks/` workspace: every `tk` command run inside that worktree resolves to the primary checkout's store, so `tk note`, `tk attach`, `tk finish` and the rest work there as-is, with no `-C`); the worktree path, branch, and pinned changeset base are recorded on the task as the evidence of work. Commit your work on that branch — commits are the evidence. Post progress with `tk note <id> "…"` as you go.
3. **Keep it updated with proof.** Attach the before state, then after-shots as you implement: `tk attach <id> --evidence <file>` (screenshots, logs, outputs survive file moves; reference them from comments as `evidence:<id>`).
4. **Hand over on the record.** `tk finish <id> --session <sid>` (or `TK_SESSION` env) stamps the session and finish time, derives the changeset from the recorded worktree/branch/base, and moves the task to `ready-to-review` — the single completion path. It prints a stat card (`N commits · +A −D · F files` plus the changes-view link) and, as its last line, the handoff line. Relay the stat card — never paste a diff into chat — then **end your message with the handoff line `tk finish` printed, unchanged** (it names every task your session has in `ready-to-review`; keep it outside code blocks so the link renders), e.g. `done, tasks to review → [tk review tk-a1b2 tk-c3d4](http://localhost:21579/tasks/tk-a1b2?review=tk-a1b2,tk-c3d4&ws=/path/to/repo)`. `tk changes <id>` reprints the card (stale counts from the finish report when the branch is out of reach), not the line. One PR per task: `tk pr create <id>` pushes the branch and opens it via gh (recorded on the task); `tk pr sync <id>` pulls its state — only when asked, never polled; `tk pr merge <id>` / `tk pr close <id>` act on it via gh and keep the branch (`tk close <id>` prunes). Never mark done by hand.
5. **After `tk finish`, end your turn — the verdict comes to you.** With the tk Claude Code plugin installed (`tk plugin install claude`), review comments sent to the agent, plain notes addressed to you (`tk comment <id> --to-agent "…"`), approve and reject arrive as your session's next prompt: do not block, poll, or sleep. That only works when `--session` is your real session id: in Claude Code `tk finish <id> --session "$CLAUDE_CODE_SESSION_ID"` (the id the plugin reads; `TK_SESSION` also works), never an invented one. Without the plugin, or in another harness, fall back to `tk watch <id> --until "status=approved|rejected"` (blocks until the reviewer decides; `--until "type=task.comment"` for review comments; exit 124 = `--timeout`, default 30m, passed with nothing new); `tk watch <id> --drain` at session start prints what you missed.
6. **Report on close.** Review rides the record: `tk review <id>` reviews the recorded diff (`tk review a b c` reviews that ordered list as one bundle, ids may be `<key>:<id>` and span projects, then the link is `/p/<key>/tasks/<id>?review=<key>:<id>,…`; `tk review` with no ids = every task in `ready-to-review`, a provisional default); `tk comments <id>` lists review comments (`tk comments resolve <id> <cid>` once addressed). Approved → `tk close <id> --reason "<what changed, where, evidence ids>"`; rejected → `tk work <id>` again, fix, `tk finish`, re-hand over. "Done" is a report on the record, not a chat message. Never close an issue whose acceptance criteria are not visibly met.

**A decision only the person can make: ask it on the task, then end your turn.** `tk ask <id> --session "$CLAUDE_CODE_SESSION_ID"` with the body as arguments or on stdin (a heredoc) holding one `:::question` block per decision (`:::question-multi` for any number, `:::question-text` for free text): the first line is the question, then one to three sentences of context, choices as `- [ ] label — why` in natural order, `Recommended: <label>` on its own line, `Stopped: <why>` only when you cannot go on, `Holds up: <work>` when other work waits; `--attach <file>` adds files. `tk say <id> --session … "…"` sends a plain message. The person answers in one reply (`tk answer`, or the web and TUI); with the tk Claude Code plugin it arrives as your next prompt ("Answers to your questions", each pick, free text and their note), so do not block, poll, or ask the same thing in chat. Without the plugin, `tk messages <id>` shows the answer.

**To get a document or plan reviewed: `tk annotate <file> --gate --session "$CLAUDE_CODE_SESSION_ID"`, then end your turn.** It opens the annotator beside you and returns at once; do not wait or poll. With the tk Claude Code plugin the decision arrives as your next prompt: `The user approved.`, `# Approved with Notes` + notes (guidance, not a request to revise), or numbered feedback to act on (nothing if they dismiss it). `--gate` adds Approve (the task becomes `approved`); `--task <id>` names the task for a file outside a task worktree.

Lifecycle: `tk close` on an approved task first lands its branch on the base branch (strategy from `merge.strategy`, default rebase; `--strategy` overrides, `--no-merge` skips) and then prunes the task's worktree and `tk/<id>` branch; a conflict or dirty tree refuses the close and the task stays `approved`. Agents never run `git merge`, `git rebase` onto main, or `git worktree` by hand. When a close is refused with a conflict, or `tk finish`/`tk show` says the branch is behind its base, run `tk sync <id>` (`--check` reports without changing anything): it rebases `tk/<id>` onto the base inside the task worktree and re-pins the changeset base. On a sync conflict the rebase is left in progress there: resolve the files, `git add` them, then `git rebase --continue` (or `tk sync <id> --continue`), or `tk sync <id> --abort`; that is the one place an agent runs `git rebase` by hand. Closing a task that is not approved is refused while its branch has commits not on the base (`--force` overrides), else prunes only when merged and clean (a refusal is a note on the close line; the close still succeeds); `tk worktree clean` lists leftover worktrees of closed tasks, `--yes` removes them. A landed task that is reopened (`tk reopen <id>`) starts a fresh round: the next `tk work <id>` creates a new `tk/<id>` from the current base with a new pinned base, and the earlier round stays on the task as history (`reopen.mode: refuse` declines; create a follow-up task instead). If `tk show`/`tk finish`/`tk close` warns that the branch was merged outside tk close, do not land it again: `tk close` closes it cleanly.

### End of session — print the work done

Before ending, update every touched task (status, notes, evidence), file follow-ups with `tk q`, then print a work-done summary: tasks touched with final status, what changed and where, the validation you ran, and evidence ids. The print mirrors the record; the record persists.

**Critical rules:**
- Explicit user or orchestrator instructions override this Tasks block.
- Don't gate the loop on chat: status changes and comments are the handoff; the record is the memory.
<!-- END TK INTEGRATION -->

<!-- trail:start -->
## Trail — repo context graph

This repo is indexed in `.trail/cache/`: small linked markdown nodes that explain each
system and carry exact file:line spans, kept in sync with the code through git.

For ANY task here — understanding how something works, finding where code lives,
or scoping a change — get context from the graph before grepping or opening
source files. Re-ask freely (it's cheap) and reuse literal identifiers you
already have (symbol, error string, file name) as the query. New to this repo?
Run `trail map` first — a token-budgeted orientation (dir clusters, hubs,
hotspots), no LLM, no key.

- Run `trail ask "<your question>" --source` → ranked nodes with the relevant
  code spans inlined (each hit's ≤8-line crux by default; `--full` for whole
  definitions when the crux isn't enough). Match the tool to the task shape:
  for understanding or editing, the top node IS the answer — cite its
  `covers:` file:line spans and edit straight from `--source`. For
  exhaustive tasks ("every occurrence / every caller of this pattern"), ranked
  results are top-N, not complete — run `trail grep "<literal>"` instead
  (exhaustive over indexed files, grouped by enclosing symbol), falling back
  to raw `grep -rn` only for unindexed files.
- `trail skeleton <file>` → every definition's signature + span, ~10× cheaper
  than reading the file; use it to skim an API surface.
- `trail callers <symbol>` gives precomputed, exact edges — who calls this.
  Add `--direction out` for what it calls, or `--depth N` to walk
  transitively for the full blast radius. For structural questions, skip
  ranking and use this directly.
- Or browse: `.trail/cache/INDEX.md` lists every node; follow the links.
- Monorepos and folders of multiple repos rank fairly across sub-projects —
  hits carry `[scope/]` labels naming which one they're from. Narrow with
  `trail ask "<task>" --in <scope>/` once you know where you're working.

If a returned span is truncated ("+N more lines"), open the file at that exact
range before finalizing. Only open source files when a node genuinely lacks a
needed detail, and then at the exact file:line the node points to — never
re-read whole files.

After big code changes, refresh the graph with `trail build` (deterministic,
no API key, $0).
<!-- trail:end -->
