<!-- BEGIN TK INTEGRATION -->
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
2. **Claim, then isolate.** `tk work <id>` claims the task and opens a worktree + branch (shared `.tasks/` workspace); the worktree path, branch, and pinned changeset base are recorded on the task as the evidence of work. Commit your work on that branch — commits are the evidence. Post progress with `tk note <id> "…"` as you go.
3. **Keep it updated with proof.** Attach the before state, then after-shots as you implement: `tk attach <id> --evidence <file>` (screenshots, logs, outputs survive file moves; reference them from comments as `evidence:<id>`).
4. **Hand over on the record.** `tk finish <id> --session <sid>` (or `TK_SESSION` env) stamps the session and finish time, derives the changeset from the recorded worktree/branch/base, and moves the task to `ready-to-review` — the single completion path. It prints a stat card (`N commits · +A −D · F files` plus the changes-view link) and, as its last line, the handoff line. Relay the stat card — never paste a diff into chat — then **end your message with the handoff line `tk finish` printed, unchanged** (it names every task your session has in `ready-to-review`; keep it outside code blocks so the link renders), e.g. `done, tasks to review → [tk review tk-a1b2 tk-c3d4](http://localhost:21579/tasks/tk-a1b2?review=tk-a1b2,tk-c3d4&ws=/path/to/repo)`. `tk changes <id>` reprints the card (stale counts from the finish report when the branch is out of reach), not the line. One PR per task: `tk pr create <id>` pushes the branch and opens it via gh (recorded on the task); `tk pr sync <id>` pulls its state — only when asked, never polled; `tk pr merge <id>` / `tk pr close <id>` act on it via gh and keep the branch (`tk close <id>` prunes). Never mark done by hand.
5. **After `tk finish`, end your turn — the verdict comes to you.** With the tk Claude Code plugin installed (`tk plugin install claude`), review comments sent to the agent, plain notes addressed to you (`tk comment <id> --to-agent "…"`), approve and reject arrive as your session's next prompt: do not block, poll, or sleep. That only works when `--session` is your real session id: in Claude Code `tk finish <id> --session "$CLAUDE_CODE_SESSION_ID"` (the id the plugin reads; `TK_SESSION` also works), never an invented one. Without the plugin, or in another harness, fall back to `tk watch <id> --until "status=approved|rejected"` (blocks until the reviewer decides; `--until "type=task.comment"` for review comments; exit 124 = `--timeout`, default 30m, passed with nothing new); `tk watch <id> --drain` at session start prints what you missed.
6. **Report on close.** Review rides the record: `tk review <id>` reviews the recorded diff (`tk review a b c` reviews that ordered list as one bundle, ids may be `<key>:<id>` and span projects, then the link is `/p/<key>/tasks/<id>?review=<key>:<id>,…`; `tk review` with no ids = every task in `ready-to-review`, a provisional default); `tk comments <id>` lists review comments (`tk comments resolve <id> <cid>` once addressed). Approved → `tk close <id> --reason "<what changed, where, evidence ids>"`; rejected → `tk work <id>` again, fix, `tk finish`, re-hand over. "Done" is a report on the record, not a chat message. Never close an issue whose acceptance criteria are not visibly met.

Lifecycle: `tk close` on an approved task first lands its branch on the base branch (strategy from `merge.strategy`, default rebase; `--strategy` overrides, `--no-merge` skips) and then prunes the task's worktree and `tk/<id>` branch; a conflict or dirty tree refuses the close and the task stays `approved`. Agents never run `git merge`, `git rebase` onto main, or `git worktree` by hand. When a close is refused with a conflict, or `tk finish`/`tk show` says the branch is behind its base, run `tk sync <id>` (`--check` reports without changing anything): it rebases `tk/<id>` onto the base inside the task worktree and re-pins the changeset base. On a sync conflict the rebase is left in progress there: resolve the files, `git add` them, then `git rebase --continue` (or `tk sync <id> --continue`), or `tk sync <id> --abort`; that is the one place an agent runs `git rebase` by hand. Closing a task that is not approved is refused while its branch has commits not on the base (`--force` overrides), else prunes only when merged and clean (a refusal is a note on the close line; the close still succeeds); `tk worktree clean` lists leftover worktrees of closed tasks, `--yes` removes them.

### End of session — print the work done

Before ending, update every touched task (status, notes, evidence), file follow-ups with `tk q`, then print a work-done summary: tasks touched with final status, what changed and where, the validation you ran, and evidence ids. The print mirrors the record; the record persists.

**Critical rules:**
- Explicit user or orchestrator instructions override this Tasks block.
- Don't gate the loop on chat: status changes and comments are the handoff; the record is the memory.
<!-- END TK INTEGRATION -->
