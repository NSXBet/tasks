---
name: tasks
description: Use when working in a repository that uses tk or Tasks for durable project task tracking, issue dependencies, blocker management, evidence, or review handoff. Trigger when the user asks to find ready work, claim or close tasks, create follow-up work, attach proof of work, hand work over for review, inspect blockers, recover project context, or choose between local planning and persistent project tracking.
---

# Tasks

Tasks is the project's durable tracker: one record per deliverable, every handoff on the record. Local plans, chat, and memory do not count as tracking.

## Reaching the tracker

Every verb below is one action. Shell forms are shown because they work in any editor. If your environment exposes Tasks as first-class actions instead of shell, take those — the verbs match by name and return structured results. Don't ask which form is right; act.

## The loop — task → review

Work runs as one loop over the issue's status. Each action emits an event (`task.created`, `task.status`, `task.commit`, `task.evidence`, `task.comment`, `task.report`) that watchers pick up — nobody waits on chat, nobody polls.

| status | who moves it | how |
|---|---|---|
| open | creator | `tk create "Change bg to blue"` — the title seeds the branch name |
| in-progress | agent | `tk work <id>` — claims, opens the work env (worktree + branch), and records both on the task |
| ready-to-review | agent | `tk finish <id> --session <sid>` — the single completion path into review |
| approved → closed | reviewer | `tk close <id> --reason "<report>"` |
| rejected | reviewer | comments land on the record; the loop restarts at `tk work <id>` |

**The contract: work in `tk work <id>` and commit there; finish with `tk finish <id> --session <sid>`; never mark done — the recorded worktree, branch, and derived diff are the evidence; wait for the verdict with `tk watch <id> --until "status=approved|rejected"`; review with `tk review <id>` and `tk comments <id>`.**

1. **Find or receive work.** `tk ready --json` lists unblocked claimable work. When the user hands you a change, create the task first — the title seeds the branch name. Clarify only if ambiguity is material: one round, asked in a comment so the question stays on the record, then commit to a reading.
2. **Claim, then isolate.** `tk work <id>` claims the task and opens a worktree + branch (shared `.tasks/` workspace: every `tk` command run inside that worktree resolves to the primary checkout's store, so `tk note`, `tk attach`, `tk finish` and the rest work there as-is, with no `-C`); the worktree path, branch, and pinned changeset base are recorded on the task as the evidence of work. `tk note <id> "…"` posts progress while you work.
3. **Prove the before state.** Capture current behavior — screenshot, log, output — and attach it: `tk attach <id> --evidence shot.png`. The record carries the proof, not your memory.
4. **Implement.** Commits are the evidence of the work. Attach after-shots of the new state as you go (`task.evidence`).
5. **Hand over.** `tk finish <id> --session <sid>` (or `TK_SESSION` env) stamps the session and finish time, derives the changeset from the recorded worktree/branch/base, and moves the task to `ready-to-review` — the single completion path. It prints a stat card (`N commits · +A −D · F files` plus the changes-view link) and, as its last line, the handoff line. Relay the stat card — never paste a diff into chat — then **end your message with the handoff line `tk finish` printed, unchanged**; `tk changes <id>` reprints the card (stale counts from the finish report when the branch is out of reach), not the line. One PR per task: `tk pr create <id>` pushes the branch and opens it via gh (recorded on the task); `tk pr sync <id>` pulls its state — only when asked, never polled; `tk pr merge <id>` / `tk pr close <id>` act on it via gh and keep the branch (`tk close <id>` prunes). Never mark done by hand; the recorded evidence is the proof of work. You're back at step 1 — `tk ready`.
   **After `tk finish`, end your turn; the verdict comes to you.** With the tk Claude Code plugin installed
   (`tk plugin install claude`), review comments sent to the agent, plain notes addressed to you
   (`tk comment <id> --to-agent "…"`), approve and reject arrive as your session's next prompt, so do not block, poll or
   sleep. That only works when `--session` is your real session id: in Claude Code run
   `tk finish <id> --session "$CLAUDE_CODE_SESSION_ID"` (the id the plugin reads; `TK_SESSION` also works), never an
   invented one. Without the plugin, or in another harness, fall back to blocking:
   `tk watch <id> --until "status=approved|rejected,task=<id>"` (or `tk watch <id> --until "type=task.comment,task=<id>"`
   for review comments) and act on the line it prints; exit 124 means the `--timeout` (default 30m) passed with nothing new.
   At session start, `tk watch <id…> --drain` prints whatever happened on your tasks while you were away. Cursors are per
   subscriber (`TK_SESSION`, or `--as <name>`).

   **The handoff line** is a markdown link whose text is the command to run and whose target is the web review:

   ```
   done, tasks to review → [tk review tk-a1b2 tk-c3d4](http://localhost:21579/tasks/tk-a1b2?review=tk-a1b2,tk-c3d4&ws=/path/to/repo)
   ```

   It names every task your session has in `ready-to-review`, so after several finishes relay only the latest one. Copy it as is, as the last line of your message and outside any code block, so chat renders it as a link — don't retype, shorten or reword it.
6. **Review rides the record.** `tk review <id>` reviews the recorded worktree, branch, and derived diff (`tk review a b c` reviews that ordered list as one bundle, ids may be `<key>:<id>` and span projects, then the link is `/p/<key>/tasks/<id>?review=<key>:<id>,…` — what the handoff line links to; `tk review` with no ids means every task in `ready-to-review`, a provisional default; `--web` opens it in the browser); reviewer comments and verdicts land on the task (`tk comments <id>` lists review comments with location and status; `tk comments send <id>` hands the open ones to the agent as one batch). TUI and web show the same record.
7. **Report on close.** Approved → `tk close <id> --reason "<what changed, where, evidence ids>"`. Rejected → read the comments, `tk work <id>` again, fix, `tk finish`, re-hand over. "Done" is a report on the record, not a chat message.

**A decision only the person can make: ask it on the task, then end your turn.** Do not guess and do not ask it in
chat: `tk ask <id> --session "$CLAUDE_CODE_SESSION_ID"` with the body as arguments or on stdin, one `:::question`
block per decision, then end your turn:

```bash
tk ask tk-a1b2 --session "$CLAUDE_CODE_SESSION_ID" <<'EOF'
:::question
Which queue should failed webhook deliveries retry on?

Retries share the jobs queue today, so one slow endpoint delays every job.

Holds up: retry worker

- [ ] The existing jobs queue — no new infrastructure
- [ ] A dedicated retries queue — isolates slow retries

Recommended: A dedicated retries queue
:::
EOF
```

`:::question` picks one choice, `:::question-multi` any number, `:::question-text` takes free text. The first line is
the question, then one to three plain sentences of context; choices `- [ ] label — why` in natural order;
`Recommended: <label>` on its own line (never move it first or mark a label); `Stopped: <why>` only when you cannot go
on; `Holds up: <work>` when other work waits; `--attach <file>` adds files (stored as evidence). `tk say <id>
--session … "…"` sends a plain message. The person answers in one reply (`tk answer <id> <thread> --pick q1=2 --note
"…"`, or the web and TUI); with the tk Claude Code plugin the answer arrives as your next prompt ("Answers to your
questions": each pick, free text, and their note). Without the plugin, `tk messages <id>` shows it.

**To get a document or plan reviewed: open the annotator beside you, then end your turn.**
`tk annotate <file> --gate --session "$CLAUDE_CODE_SESSION_ID"` (a task id works too; `--task <id>` names the task the
notes land on for a file outside a task worktree) opens the TUI annotator in a split next to your terminal (cmux, herdr
or tmux; elsewhere it prints the command for the person to run) and returns at once. Do not wait, poll, or sleep: end your
turn. The decision arrives as your next prompt with the tk Claude Code plugin: `The user approved.`, `# Approved with
Notes` followed by their notes (non-blocking guidance: do not redo the document, carry them into the work), or numbered
feedback (`# Annotations on <file>`) to act on; if they dismiss it you hear nothing. `--gate` adds Approve (the task
becomes `approved`); without it the person can still send notes with `E`. For scripts: `--gate --json
--result-file <path> [--require-approval]` writes `{"decision":"approved|annotated|dismissed","feedback":"…"}`.

Lifecycle: `tk close` on an approved task first lands its branch on the base branch (strategy from `merge.strategy`, default rebase; `--strategy` overrides, `--no-merge` skips) and then prunes the task's worktree and `tk/<id>` branch; a conflict or dirty tree refuses the close and the task stays `approved`. Agents never run `git merge`, `git rebase` onto main, or `git worktree` by hand. When a close is refused with a conflict, or `tk finish`/`tk show` says the branch is behind its base, run `tk sync <id>` (`--check` reports without changing anything): it rebases `tk/<id>` onto the base inside the task worktree and re-pins the changeset base. On a sync conflict the rebase is left in progress there: resolve the files, `git add` them, then `git rebase --continue` (or `tk sync <id> --continue`), or `tk sync <id> --abort`; that is the one place an agent runs `git rebase` by hand. Closing a task that is not approved is refused while its branch has commits not on the base (`--force` overrides), else prunes only when merged and clean (a refusal is a note on the close line; the close still succeeds); `tk worktree clean` lists leftover worktrees of closed tasks, `--yes` removes them. A landed task that is reopened (`tk reopen <id>`) starts a fresh round: the next `tk work <id>` creates a new `tk/<id>` from the current base with a new pinned base, and the earlier round stays on the task as history (`reopen.mode: refuse` declines; create a follow-up task instead). If `tk show`/`tk finish`/`tk close` warns that the branch was merged outside tk close, do not land it again: `tk close` closes it cleanly.

## Verbs

| verb | shell form | notes |
|---|---|---|
| ready | `tk ready [--json] [--claim]` | unblocked, claimable |
| blocked | `tk blocked` | open issues with unclosed blockers |
| create / q | `tk create "title" [-t type] [-p 0-4] [--parent --labels --assignee]` / `tk q "title"` | `q` prints only the new id |
| show | `tk show <id>` | full record |
| list | `tk list --status s` | shorthands: `--open --closed --all --ready-to-review --approved --rejected` |
| update / claim | `tk update <id> [--status --branch --title --priority --assignee --owner]` / `--claim` | `--claim` = assignee + in-progress, atomic |
| comment | `tk comment <id> "body"` | `--stdin` for pipes |
| note | `tk note <id> "text"` | appends to the issue notes |
| ask / say | `tk ask <id> --session <sid> [body\|-]` / `tk say <id> --session <sid> "text"` | questions (`:::question` blocks) or a message to the person; the answer comes back to that session |
| annotate | `tk annotate <file\|id> [--gate] --session <sid>` | opens the annotator beside you and returns; end your turn, the decision arrives as your next prompt |
| messages / answer | `tk messages [<id>] [-A]` / `tk answer <id> <thread> --pick q1=<choice> --text q2="…" --note "…"` | the person's side: open questions (across projects with `-A`), one reply |
| attach / detach | `tk attach <id> <path>` / `tk detach <id> <path\|name\|id>` | see below |
| finish | `tk finish <id> --session <sid>` | into `ready-to-review`; prints the stat card, then the handoff line to relay |
| review | `tk review [<id>…] [--web]` | one id = that task; several = one ordered bundle; none = all `ready-to-review` (provisional) |
| close / reopen | `tk close <id> [--reason text]` | reason is appended to the record |
| defer | `tk defer <id> [until]` | default +24h; `undefer` restores |
| structure | `tk dep <id> add\|rm <t>` · `tk link <a> <b>` · `tk label add\|rm <id> <l>` · `tk assign <id> <u>` · `tk priority <id> <0-4>` · `tk tag <id> <l>` | blocks, labels, ownership |
| lifecycle | `tk rename <old> <new>` · `tk duplicate <id> --of <c>` · `tk supersede <id> --with <n>` · `tk delete <id>...` | retargets deps/parents |
| read | `tk query "status=open"` · `tk search text` · `tk history <id>` · `tk tree` · `tk graph [id]` · `tk epic <id>` · `tk children <id>` · `tk stale` · `tk orphans` · `tk duplicates` | query surface |

## Attachments, plans, evidence

Attachments are **references, not copies** — they store a path plus optional metadata. Path resolution: a bare name (`foo.yaml`) means the repo root's `foo.yaml`; relative paths resolve against the current working directory and are stored workspace-relative; absolute paths are stored as-is. Reference files that already exist.

- One-off file: `tk attach <id> docs/spec.md --attach-metadata kind=spec`.
- **Plan files**: when the user says "plan", "plan file", or hands you a markdown plan, use `--plan`:
  `tk create "auth rework" --plan .agents/plans/auth.md`.
  This attaches the file with `kind: plan` metadata; setting a new plan **replaces the prior plan attachment** and leaves other attachments untouched. One plan per issue.
- Repeatable: `tk create "t" --attach foo.yaml --attach 'docs/plan.md={"kind":"plan"}'` (inline JSON = metadata).

## Evidence blobs

`tk attach <id> --evidence <path>...` **copies bytes into the workspace** (`.tasks/attachments/`), replacing path references: entries become `{kind, id (ev-…), name, mime, size, sha256}`. Use it for proof of work — screenshots, logs, outputs — that must survive the file moving.

- Stored backend: `attachments.store` in `.tasks/config.json` (`fs` default; `s3`/`postgres` available); `attachments.lfs` tracks `fs` blobs with git-lfs.
- Every path after `--evidence` is ingested (`--evidence a.png b.png c.png`); the confirmation counts them. A missing file or two paths with the same file name fail the whole call — nothing is stored.
- Re-attach with the same file name replaces the prior evidence entry in place (same id, new bytes).
- No file on disk? Pipe it: `cat mock.svg | tk attach <id> --evidence - --name mock.svg` (`--name` required with `-`; it sets the mime and the replace-by-name identity). Over MCP: `issue_attachEvidence { id, name, content, encoding?, kind? }` (`base64` for binary).
- Say what the evidence shows: `--kind mock|before|after` tags every blob of the call (`tk attach <id> --evidence before.png --kind before`); `tk show` prints it and review uses it to pair before with after. Re-attach with another `--kind` to change it.
- Reference evidence from comments as `evidence:<id>` (e.g. `see evidence:ev-a1b2c3`); `tk detach <id> <name-or-id>` removes the entry and its stored bytes.

## Leases — shared resources

Parallel sessions share physical resources a worktree can't isolate (simulator,
dev ports, a seeded DB). Before touching a shared resource, hold a lease; the
book is `<workspace>/.tasks/leases.json` and every session can see it.

```bash
tk lease acquire ios-sim --purpose "verify accounts" --task tk-abc1   # hold (TTL 15 min default)
tk lease list                                                         # who holds what, time left
tk lease renew ios-sim                                                # extend your hold
tk lease release ios-sim                                              # drop it when done
```

- One holder per name: a second acquire fails naming the holder and time
  remaining; `--wait <ms>` queues instead of failing (cap 5 min).
- `--task <id>` ties the hold to an issue — typos fail at acquire time.
- Holds expire on their own, so a crashed session never deadlocks a resource;
  `renew` in long windows.
- This is coordination by convention, not enforcement: bypassing a lease is a
  reviewable violation, like bypassing the issue loop.

## Rules

- One issue per deliverable; `parent` for subtasks of an epic, `dep` for blockers.
- Never close an issue whose acceptance criteria are not visibly met — say what you did in the close reason.
- Don't gate the loop on chat: status changes and comments are the handoff; the record is the memory.
- Prefer `--json` when parsing `tk` output programmatically; `--markdown` renders `## id — title` sections.
- `tk onboard install|check|remove` manages the marked tk block in `AGENTS.md` (`--file <path>` targets another instruction file; `--tool claude|gemini` selects that agent's default instruction filename). `install` replaces the versioned, hash-stamped section (byte-identical no-op when current), `check` exits 0 only when current, `remove` strips only the managed section. Bare `tk onboard` prints the block. Re-run install after upgrading tk.
- `tk skill path` prints this skill's installed location; `tk skill install` copies the skill directory into `.agents/skills` (project default) or `~/.agents/skills` (`--global`); `--tool claude|omp|pi|codex` targets that agent's skills root instead (e.g. `.claude/skills`, `~/.omp/agent/skills`); `--force` replaces an existing install. Copies do not track upgrades: each is stamped with the tk version and a content hash at install time, and `tk skill status` lists every installed skill and `AGENTS.md` block as `current`, `stale` or `modified` with the command that refreshes it — run it after upgrading tk.
