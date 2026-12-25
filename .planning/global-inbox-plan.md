# Global inbox for tk — plan

Status: draft for discussion, 2026-11-20, revision 8. Every decision D1–D18 is made; D11 opened a separate web-rewrite design. Phase 1 is under way (tk epic tasks-ihuf); every other one is marked **PENDING** with the options and a suggestion. The feature list is in section 6, at the end.

## 1. Goal (as stated by Yuri)

- Build something like the Plannotator Inbox inside `tk`: one window that lists work across every project on the machine.
- The directory becomes optional. With no directory, the inbox lists all open projects; choosing a directory is a filter.
- Keep the existing review-list idea (pass a list of tasks, render them as an ordered list).
- Copy the mechanism by which an agent pushes things to the inbox and gets the answer back.
- Added in revision 2:
  - A timeline (meaning still to confirm, see D9).
  - Copy the Plannotator Inbox one to one, but attached to tasks.
  - Copy the HTML renderer that allows comments on the rendered page.
  - Copy the markdown tool with all its features.
  - End the plan with a grouped feature list: what Yuri asked for plus other features worth copying.
- Added in revision 3:
  - A local pull-request workflow: a task's worktree is the pull request. Closing an approved task merges it; add a reopen and a sync, as a GitHub PR has. Agents must stop managing worktrees and merges by hand.
  - The TUI and the web page are a feature pair, as far as a terminal allows.
- Working mode: Yuri makes the architecture decisions. The orchestrating session only discusses, plans and dispatches cheaper subagents; it does not implement.

Reminder from Yuri, 2026-11-21: the core is copying the Plannotator workflow — the agent sends to the interface and pulls the person's interactions (answers, comments, approvals) back into its session. Plannotator now also has a TUI ("Plannotator TUI", a Herdr plugin for annotating in the terminal and sending it back to agents), which the tk TUI can copy too. Phase 1 is plumbing for this; the loop itself is phase 2 (D5, D6, D9).

Status 2026-11-22: phase 1 (tasks-ihuf) and phase 2 (tasks-eyd0) closed; web rewrite (tasks-zdka) done except tasks-mbyr (release binary runs the daemon/tk web), deferred by Yuri. Local PR workflow D13–D17 done (close lands, sync rebases, reopen fresh, manual-merge detection).

## 1a. Ground rules (stated by Yuri, 2026-11-20)

1. **The goal is to copy the Plannotator Inbox.** When a choice is open, the default is what Plannotator does.
2. **The inbox is a new tab beside the Review tab.** Review stays as it is.
3. **Nothing is removed; existing features may be changed where needed** (revised by Yuri 2026-11-21; was "additive only"). Several ways of doing the same thing may coexist so they can be compared side by side.
4. **Incremental.** Work lands in small steps, each usable on its own.
5. **Treat it as throwaway.** These are experiments to look at, not final designs; cheap to build and cheap to drop matters more than polish.

What the rules change in the pending decisions (suggestions only; the decisions stay Yuri's):

| Decision | Effect |
|---|---|
| D3 task naming | Whatever is chosen, today's `/tasks/<id>?review=…&ws=…` links keep working |
| D4 where the list is assembled | The single-project web page keeps working; the cross-project view is added beside it |
| D8 phasing | Rule 4 points to more than two phases: one small step per feature group |
| D11 where viewers are built | New screens are added beside the existing page, not by rewriting it |
| D12 message storage | Decided: extend review threads. To honour rule 3 the extension must be backward compatible: new optional fields only, existing threads and the Review tab unchanged |
| D13 what merges | Decided: closing an approved task merges. This is the one place an existing command changes behaviour, by Yuri's choice |
| D16 reopen | Today's status-only reopen keeps working; the branch handling is added on top |
| D18 TUI / web pair | Decided: every feature ships in both at once |

## 2. Established facts

### 2.1 How the Plannotator Inbox works (read from the local install, v0.29.0)

| Aspect | Mechanism |
|---|---|
| Agent tool | One tool, `plannotator_inbox`, with an `action` field: `send_message`, `read_thread`, `search`, `resolve_message`, `snooze_thread`, `thread_pulls`, `submit_guide`, `get_guide_brief` |
| Message body | Markdown with `:::question` / `:::action` blocks, inline pictures `![alt](path)`, files in `attachments` |
| Identity | A Claude Code plugin module adds `project_path` and the session id; the agent never passes them |
| Transport | Plugin module → `POST http://127.0.0.1:<dynamic port>/mcp` with a bearer token; port and token read from `~/.plannotator/inbox/inbox.json`; the module starts the daemon if it is down |
| Other agents | A stdio MCP shim forwarding to the same HTTP server; `plannotator inbox call` for scripts |
| Storage | Append-only JSONL per project (`messages.jsonl`, `questions.jsonl`, `annotations.jsonl`) with a global increasing `seq`; no database |
| Attachments | Referenced by path plus sha256, and snapshotted to `blobs/<sha256>` ("as sent" vs "current on disk") |
| Scoping | Global per machine; project is a tag keyed `<folder-name>-<6hex>`; the UI filters by project |
| Threads | Thread id = first message id; a `thread` name resolves to the newest open thread of that name in the project |
| UI updates | React page served by the daemon; server-sent events at `/api/inbox/events`, 10 s heartbeat |
| Reply path | The plugin module long-polls `POST /api/inbox/bridge/poll`; holds the reply until the session is idle; claims it with an atomic `mkdir` lock; injects it as a new user turn (`$.prompt.submit`) |
| Reply content | One serialized message: the person's words, answers to questions, feedback on quoted text, annotations on attached files |
| Agents with no wake | The reply waits; the agent polls with `read_thread` |

Not determined: the exact poll request/response schema, internal reply serialization, whether `seq` is the catch-up cursor.

### 2.2 Where tk stands today

| Area | Today | Source |
|---|---|---|
| Workspace resolution | `rootFrom` walks up from cwd for `.tasks/`; override with `--directory` / `-C`; no env var. A near-identical copy exists in `@tasks/surface` | `packages/cli/src/tk.ts:159`, `packages/surface/src/discover.ts:14` |
| Daemon | One per user on a unix socket (`tmpdir()/tkd.sock`); holds `Map<root, surface>` for many workspaces; exits after 10 idle minutes | `packages/daemon/src/socket.ts:11`, `server.ts:56,76` |
| RPC frame | `{v, id?, root?, method, params?}`; `root` required except for `hello`; `PROTOCOL_VERSION = 2`, `VERBS_VERSION = 8`, strict equality | `packages/rpc/src/protocol.ts:15,30,36-47` |
| Web server (21579) | Single mutable `active` workspace; `?ws=` repoints it for every tab; `/api/rpc` injects `active.root` | `packages/web/src/server.ts:187,~533,~790` |
| Machine registry | None. `web-workspaces.json` lives inside the last-opened workspace's `.tasks/` | `packages/surface/src/runtime.ts:224` |
| Task ids | `<prefix>-<random>`, prefix per workspace (default `tk`); unique only within a workspace | `packages/surface/src/operations/create.ts:9,82` |
| Review list | `tk review a b c` → `/tasks/<first>?review=a,b,c&ws=<path>`; the URL is the bundle, nothing is stored; one `ws` per URL | `packages/domain/src/review-record.ts:94-96,~140` |
| Session lookup | `sessionReviewIds` scans one workspace for `ready-to-review` tasks with `metadata.agent_session` | `packages/domain/src/review-record.ts:181` |
| Live updates | One SSE stream tailing the active workspace's `events.jsonl`; `seq` is per workspace | `packages/web/src/server.ts:~495` |
| Agent → human | Notes, comments, review comments, evidence blobs under `.tasks/attachments/`. No free-standing message or question | `packages/rpc/src/verbs.ts`, `packages/workspace/src/attachments.ts:39` |
| MCP | The daemon exposes every verb as an MCP tool; `tk mcp` is a stdio bridge | `packages/daemon/src/mcp.ts` |
| Name clash | `inbox.list` / `inbox.read` / `inbox.archive` already exist: read markers over agent runs | `packages/surface/src/runtime.ts:150-170` |
| Doc error | AGENTS.md says Dolt; backends are file, sqlite, postgres | `packages/workspace/src/config.ts:21-34` |

### 2.3 Claude Code plugin route

`/Users/yuri/DotFiles/submodules/claude-plugins` uses the same module API as Plannotator's inbox module. Its plugins already call `$.tool.register`, `$.session.id`, `$.session.cwd`, `$.prompt.fill`, `$.process.spawn`. Plannotator's module additionally uses `$.prompt.submit` and `$.session.append`. Not yet verified: a tk plugin calling those two.

### 2.4 What tk's task view already has

| Area | Today | Source |
|---|---|---|
| Task view tabs | Evidence, Diff, Comments. Comments is a flat list with no reply or compose box | `packages/web/src/app.html:1034,1057,1083` |
| Per-task timeline | None in web, TUI or CLI. The event log exists but nothing shows it per task in order | `packages/surface/src/events/log.ts:197` |
| Note | `{id, issueId, author, text, createdAt}`. Flat; author is a free string; no kind, anchor, reply parent or resolved state | `packages/domain/src/issue.ts:43` |
| Review thread | Anchored to file, line range, side or `evidence:<id>`; has replies; status `open → sent → resolved/dismissed` (draft, then send). Stored in the issue's metadata under `reviewThreads` | `packages/review/src/core/review/commentStore.ts:22-55,155` |
| Markdown | Rendered server-side only, in the artifact "doc" view, with `Bun.markdown` and a hand-written scrubber. Block-level comment gutter. No mermaid, no code highlight outside diffs | `packages/web/src/review.ts:453-471` |
| Evidence | Images only. No HTML, video or text rendering | `packages/web/src/app.html:1070` |
| Blob route | Sends `content-security-policy: default-src 'none'; … sandbox`, which blocks scripts | `packages/web/src/server.ts:121-129` |
| Anchors | Line, block or whole evidence item. No text-selection anchor, no pin on a point | — |
| Front end | One hand-written 2,337-line `app.html`, no framework. One React island (the diff review) built with `Bun.build` at server time | `packages/web/src/server.ts:72-86` |
| TUI | Shows comments and evidence. No written web/TUI parity rule; the stated convention is "one facade, four frontends" | `docs/src/content/docs/architecture.md:98` |

### 2.5 Plannotator features, as read from its source

Two corrections to how the features were described:

- **The markdown tool is an annotator, not an editor.** The person cannot edit the text. Changes reach the agent only as annotations inside the reply. Annotation types are comment, deletion and global comment; there is no insertion or replacement type.
- **Plannotator has no inbox timeline.** The closest things are a Settings → Activity chart (threads hour by hour) and the comment rail on videos. A per-task timeline would be tk's own feature.

The full inventory is folded into the feature list in section 6.

### 2.6 How a task branch reaches main today

Yuri's assumption was that closing a task merges its worktree. The code does not do that.

| Step | What happens | Source |
|---|---|---|
| Approve | Sets status `approved`. Touches no branch | `packages/surface/src/operations/mutate.ts:77-97`, `packages/web/src/app.html:1380-1388` |
| `tk close` | Sets status, freezes the diff, then prunes the worktree and branch only if already merged and clean. Never merges. Succeeds even when pruning is refused | `packages/cli/src/tk.ts:560-574`, `packages/git/src/prune.ts:64-112` |
| Local merge | No command. tk runs no `merge`, `rebase`, `pull` or `fetch` anywhere | — |
| `tk pr merge` | Merges through GitHub only; needs a pushed branch and a PR. Strategy flags `--merge / --squash / --rebase` exist | `packages/surface/src/operations/pr.ts:117-138`, `packages/surface/src/gh.ts:87-94` |
| "Merged" test | Compares against the base pinned at `tk work`; if local main is not strictly ahead of the remote's main it compares against the remote, so a local merge on a diverged main is missed | `packages/git/src/prune.ts:25-38`, `packages/git/src/commands.ts:38-51` |
| "Clean" test | No uncommitted or untracked files, and no stash anywhere in the repo (the stash list is repo-wide) | `packages/git/src/commands.ts:308-328` |
| `tk reopen` | Status back to `open` only. Does not recreate a pruned worktree or branch | `packages/cli/src/tk.ts:561` |
| `tk work` after a prune | Recreates the branch at current HEAD but keeps the old pinned base, so the diff includes everything merged since | `packages/cli/src/tk.ts:809-826` |
| Sync | None. Nothing updates a branch from its base or reports behind / conflict state. `tk finish` does not notice main moved | `packages/surface/src/operations/finish.ts:46-83` |
| `tk pr sync` | Reads PR state from GitHub. Does nothing to the local branch | `packages/surface/src/operations/pr.ts:103-110` |
| Agent guidance | `tk prime`, the AGENTS.md block, the tasks skill and the docs say close "prunes … when merged and clean". None says who merges, none forbids manual `git merge` or `git worktree` | `packages/cli/src/presentation.ts:819-830`, `packages/cli/templates/agents/tk-section.md`, `packages/cli/skills/tasks/SKILL.md` |
| Guardrails | Git hooks only import/export task data. Nothing detects a manual merge of a `tk/<id>` branch | `packages/cli/src/hooks.ts:21,752-758` |
| Leftover worktrees | Found only by running `tk worktree clean` | `packages/cli/src/tk.ts:222-344` |

So an agent that merges by hand and then closes is doing the only thing that works locally today.

### 2.7 TUI parity: what a terminal allows

The TUI is OpenTUI 0.5.11 on React 19. Read from code and type definitions; no terminal experiment was run, so every capability below is untested.

| Feature | Verdict | In the TUI | What is lost |
|---|---|---|---|
| Task thread | Parity, different interaction | Scrollable message blocks, fold with a key, pictures through the existing image component | Sharp pictures outside kitty-protocol terminals; needs a real markdown renderer (today's is 30 lines, no inline styles or wrapping) |
| Question cards | Parity, different interaction | Keys for pick, accept recommended, other, note, skip, pager; mouse click also works | Nothing functional |
| Reply composer | Parity | The multi-line text box the TUI already uses, one send bundling answers and comments | Little |
| Markdown annotator | Degraded | Block cursor, then extend by word or sentence, then comment / delete / label; outline and comment list as side panes | Pixel-precise drag selection. Needs a new renderer that keeps a map from screen cell to source offset |
| HTML viewer | Not feasible as a live page | List of the page's pinned comments with reply and resolve, plus a link that opens the web viewer | Rendering the page and click-to-pin |
| Global list | Full parity | Existing list and board patterns | None |
| Timeline | Full parity | Scrollable event list | None |
| Code line comments | Parity, different interaction | Add a line cursor to the diff view (today it steps by hunk) | — |
| Image region markup | Degraded | Image plus a list of regions | Free-form drawing |
| Video comments | Not feasible | List of timed comments plus a link | Playback |

Shared code: data and rules already sit in one facade (`@tasks/surface`) and in browser-safe models (`@tasks/review`) that both front ends import. View code is separate. Parity is therefore mostly a rendering question, provided new logic (thread folding, question state, drafts, annotation anchors) goes into the shared packages and not into the web client.

## 3. Decisions

### D1. How the machine knows which projects exist — DECIDED: global registry file (option A)
Decided by Yuri in the Inbox on 2026-11-21.
- A. Global registry file (e.g. `~/.tk/workspaces.json`), written whenever a `tk` command resolves a root. Survives daemon restarts; first machine-level state tk writes; needs pruning.
- B. Daemon memory only (the existing `surfaces` map). No new state; forgotten after 10 idle minutes.
- C. Filesystem scan of configured parent dirs for `.tasks/`. Finds never-opened projects; slow, needs config.
- Suggestion: A.

### D2. What "open projects" means — DECIDED: every registered workspace (option A)
Decided by Yuri in the Inbox on 2026-11-21.
- A. Every registered workspace.
- B. Only workspaces with non-closed tasks.
- C. Only workspaces with something waiting on Yuri (ready-to-review, unanswered questions).
- Suggestion: none yet; this is a product call.

### D3. How a task is named across projects — DECIDED: project key plus id (option A)
Decided by Yuri in the Inbox on 2026-11-21. Today's `/tasks/<id>?review=…&ws=…` links keep working (ground rule 3).
- A. Qualified reference: workspace key + id (`/p/<key>/tasks/<id>`, `review=<key>:<id>,…`). No data migration; every URL, deep link and handoff line changes shape.
- B. Unique prefix per workspace, enforced at registration. Short URLs; existing `tk-` projects need renaming.
- C. Globally unique ids for new tasks. Old ids still collide; does not say which workspace to open.
- Suggestion: A.

### D4. Where the cross-project view is assembled — DECIDED: in the daemon (option A)
Decided by Yuri in the Inbox on 2026-11-21.
- A. In the daemon: `root` optional on list-type verbs, fan-out over registered workspaces. Serves web, TUI, CLI and MCP; wire contract changes (version bump, `rpc.md`).
- B. In the web server only. No protocol change; TUI and CLI get nothing.
- C. A materialized global index fed by events. Fast with many projects; a second source of truth.
- Suggestion: A.
- Follows in every option: the web server's single `active` root is replaced by a workspace named per request; live updates become one stream multiplexing per-workspace tails, each event tagged with its workspace.

### D5. What an inbox item is — DECIDED: task-bound messages (option B)
Decided by Yuri on 2026-11-20: "copy one to one inbox idea, but attached to tasks".
- A. Tasks only: the review list made global.
- B. Task-bound messages: a thread is a task; messages are its comments, extended with `:::question` blocks and inline pictures.
- C. Free-standing threads: a new message store like Plannotator's, optionally linked to a task.
- Still open: a new name, since `inbox.*` verbs are taken.

### D6. How the answer reaches the agent — DECIDED: wake the idle session (option B)
Decided by Yuri in the Inbox on 2026-11-21. Needs a check first: a `tk` plugin calling `$.prompt.submit` has not been run yet.
- A. Blocking wait (`tk watch <id> --until …`), as today.
- B. Wake the idle session: a Claude Code plugin long-polls the daemon and injects the reply as a new turn.
- C. Poll only.
- Suggestion: A first, B later.

### D7. Where the Claude Code plugin lives — DECIDED: in the `tasks` repo, next to `pi-extention` (option B)
Decided by Yuri in the Inbox on 2026-11-21.
- A. In `claude-plugins` (dotfiles). Matches the other plugins; versioned apart from tk.
- B. In the `tasks` repo, next to `pi-extention`. Versions with the daemon contract; a second marketplace to register.
- Suggestion: B.

### D8. Phasing — DECIDED: two phases (option A)
Decided by Yuri in the Inbox on 2026-11-21. Phase 1 = D1–D4 (directory becomes a filter). Phase 2 = messaging, viewers, local pull requests.
- A. Two phases: D1–D4 (directory becomes a filter) first, then D5–D7 (messaging).
- B. One phase.
- Suggestion: A.

### D9. What "timeline" means — DECIDED: it is the task chat
Decided by Yuri 2026-11-21: the task's Comments tab grows into the task chat in web and TUI — agent and person messages, question cards and replies in order, with a compose box, built on the extended review threads. Notes and review comments show in it; status changes and evidence appear as one-line events. The options below are kept for history.
- A. A per-task chronological view: messages, questions and answers, status changes, evidence, review verdicts and PR events in one stream. This would be the thread itself.
- B. A cross-project activity view: what happened across all projects, newest first.
- C. A schedule for this plan (phases and order).
- Suggestion: A.

### D10. Markdown tool — DECIDED: annotate plus suggested edits (option B)
Decided by Yuri 2026-11-21.
- A. Annotate only, as Plannotator does: comment, mark for deletion, global comment, quick labels.
- B. Annotate plus suggested edits: add insertion and replacement, which Plannotator lacks.
- C. Real editing: the person changes the file and the agent gets the diff.
- Suggestion: A first.

### D11. Where the rich viewers are built — DECIDED: React, as a complete rewrite of the web app
Decided by Yuri 2026-11-21: rewrite the web app as a real React app with state management, in its own worktree, replacing today's hand-written page. Its architecture is designed with Yuri question by question (Inbox thread "tk web rewrite"). Step 1.5 (web Inbox tab) is the rewrite's first screen (W8). Round 1 of the design is in section 3a.
- A. In the existing React island (or a second one beside it). The thread, markdown tool and HTML viewer are stateful; React and `Bun.build` are already in the web package.
- B. In the hand-written `app.html`. No new build surface; the file is already 2,337 lines.
- Suggestion: A.

### D12. Where thread messages are stored — DECIDED: extend review threads (option A)
Decided by Yuri in the Inbox on 2026-11-20.
- A. Extend the existing review-thread store: add a message kind (agent / person), question and action cards, and new anchor types. Reuses the draft-then-send flow; the store lives in issue metadata, which grows with every message.
- B. A new per-task message log beside it (append-only, like `events.jsonl`). Clean model for long threads; two comment systems until the old one is folded in.
- C. Extend plain notes. Smallest change; notes have no anchor, kind or reply structure today.
- Follows: review threads live in the issue's metadata, so the task record grows with every message; question cards, an agent / person author kind and the new anchor types (text selection, HTML element) are added as optional fields.

### D13. What merges a task branch — DECIDED: closing an approved task merges, then prunes (option A)
Decided by Yuri in the Inbox on 2026-11-20.
- A. `tk close` on an approved task merges, then prunes. One command; close becomes able to fail (conflict).
- B. A separate `tk merge <id>`; `tk close` refuses or warns when the branch is unmerged. Mirrors `tk pr merge`; two steps.
- C. Approving merges. Fewest steps; a click in the web page changes main.
- On a merge conflict the close is refused and the task stays `approved` until the branch is synced (confirmed by Yuri, 2026-11-21). Closing a task that is not approved is refused, unless `--force`, when its branch has commits not on main (Yuri, 2026-11-21). There is no standalone `tk merge` command: `tk close` is the only way a task lands, with `--strategy` on close (Yuri, 2026-11-21).

### D14. Default merge strategy — DECIDED: rebase, configurable in config
Decided by Yuri 2026-11-21. Existing task tasks-8bfm ("tk merge <id>" with a configurable strategy) already covers most of this.
- A. Merge commit (`--no-ff`). Matches the repo's current history (`Merge branch 'tk/…'`).
- B. Squash. One commit per task; loses the branch's commits on main.
- C. Rebase. Linear history; rewrites commit ids.
- Suggestion: A, with the existing `--squash` / `--rebase` flags as overrides.

### D15. What sync does — DECIDED: report, and update by rebasing the task branch onto main (option C)
First decided as option B (merge main in) on 2026-11-21; revised by Yuri the same day to option C after landing tasks-irnn showed that a rebase close discards the merge commit holding a conflict fix, so the conflict returns.
- A. Report only: behind / ahead counts and whether it would conflict, shown on the task.
- B. Report plus update by merging main into the task branch.
- C. Report plus update by rebasing the task branch onto main.
- Suggestion: B. The pinned base must then move with the update, which it never does today.

### D16. What reopen does once the branch is merged — DECIDED: start fresh, configurable
Decided by Yuri 2026-11-21: a fresh branch from current main with a new pinned base by default; the behaviour is a config setting.
- A. Reopen starts a fresh branch from current main with a new pinned base; the earlier merged round stays as history on the task.
- B. Reopen is refused after a merge; a follow-up task is created instead.
- C. Reopen reverts the merge on main and restores the branch.
- Suggestion: A.

### D17. How agents are kept off manual git — DECIDED: instructions plus detection (option B)
Decided by Yuri 2026-11-21.
- A. Instructions only: rewrite `tk prime`, the AGENTS.md block, the tasks skill and the docs to say tk merges and prunes, and that agents never run `git merge` or `git worktree` on task branches.
- B. Instructions plus detection: tk notices a `tk/<id>` branch merged outside tk and says so on the task.
- C. Instructions plus a block: a git hook refuses a manual merge of a `tk/<id>` branch.
- Suggestion: B.

### D18. How strict the TUI / web pair is — DECIDED: both at once (option A)
Decided by Yuri in the Inbox on 2026-11-20.
- A. Every feature ships in both at once; where the terminal cannot do it, the smallest counterpart from section 2.7 ships with it.
- B. Web first, TUI follows per feature. Faster; the pair drifts for a while.
- C. Parity for the thread, questions, composer, list and timeline; viewers are web-only with a link from the TUI.
- Follows: where the terminal cannot do a feature, its smallest counterpart from section 2.7 ships with it. Shared logic goes in `@tasks/surface` / `@tasks/review`, never in the web client.

## 3a. Web rewrite design (Inbox thread "tk web rewrite")

Round 1, decided by Yuri 2026-11-21:
- W1. Scope: frontend first; the server may be changed where the new app needs it.
- W2. Build tool: Vite.
- W3. State: TanStack Query for server data, Zustand for screen state.
- W4. Router: TanStack Router.
- W5. Styling: Tailwind with shadcn/ui (Radix underneath).
- W6. Location: a new package beside `@tasks/web`; the old page is deleted once the new app does everything it did.
- W7. The existing diff review island comes into the new app as a normal component tree.
- W8. Phase 1's web Inbox tab (step 1.5) is built in the rewrite. Revised by W12: Review is the first screen moved over, Inbox the second.

Facts for round 2 (read from `packages/web/src/server.ts`):
- `POST /api/rpc` already forwards any verb to `dispatchRpc`; the server injects `root` from its single mutable `active` workspace and refuses a client-sent `root`.
- `GET /events` is SSE but only carries "reload"; `GET /api/events?after=` is a paged read of the active workspace's event log (polled).
- The rest are hand-written REST routes (`/api/board`, `/api/issue/:id[/sub]`, `/api/review/...`, `/api/sprint/*`, blobs).

Round 2, decided by Yuri 2026-11-21:
- W9. API: only the verb route `/api/rpc`, with a typed client generated from `@tasks/rpc` verbs; missing verbs are added to the verb list (with `rpc.md` and version bumps). Blobs stay a plain URL.
- W10. Project addressing: every request names its project key; the key is in the page address (`/p/<key>/tasks/<id>`); the server drops its "active" project; old `?ws=` links redirect.
- W11. Live updates: WebSocket (not SSE).
- W12. Layout: today's tabs-across-the-top layout. The rewrite moves Review over first with nothing lost; Inbox is then added as a new tab beside Review. No three-pane layout for now (confirmed by Yuri 2026-11-21).
- W13. Markdown tool and HTML viewer: full-screen page with its own address, opened from the task; comments land in the task chat with a link back to the spot.
- W14. Tests: Vitest + Testing Library for parts, a few Playwright runs of the main flows.
Round 3, decided by Yuri 2026-11-21:
- W15. The new app takes `/` straight away; the old page moves to `/legacy/` until the new app does everything.
- W16. Review moves over with the same screens and behaviour, rebuilt with shadcn parts.
- W17. List, Board, Graph and Insights move after the Inbox; until then the new app's left bar links to them on the old page.
- Build order (tk epic `tasks-zdka`): 1 skeleton `tasks-xric` (blocked by `tasks-irnn` for project keys) → 2 Review `tasks-rmvi` → 3 Inbox `tasks-k6bx` (step 1.5) → 4 List/Board/Graph/Insights `tasks-9xvs` → 5 delete the old page `tasks-7qda`. Then phase 2's chat and viewers, with their own design round.
- My calls: the typed client imports types straight from `@tasks/rpc` (no codegen); the WebSocket is served by `tk web`, fed by the cross-project event stream (step 1.4).
- My call: in development Vite forwards `/api` (and the WebSocket) to `tk web`; in a release `tk web` serves the built files from inside the binary.

## 4. Work breakdown

### Phase 1: the directory becomes a filter

Started 2026-11-21. tk epic `tasks-ihuf`: 1.1 `tasks-irnn` (in progress), 1.2 `tasks-c2g8`, 1.3 `tasks-xnf5`, 1.4 `tasks-ljlb`, 1.5 `tasks-k6bx` (first screen of the web rewrite, see W8), 1.6 `tasks-9rxw`, 1.7 `tasks-met2`. Docs ride with each step.

Built on D1–D4, D18 and ground rules 2–4. Each step is usable on its own; today's single-project behaviour keeps working throughout.

| Step | What it delivers | Depends on |
|---|---|---|
| 1.1 Registry | A machine-level file listing every workspace. Any `tk` command that resolves a root adds it, with its key `<folder-name>-<6hex>`. A `tk workspaces` command lists them and prunes folders that no longer exist. The duplicated `rootFrom` is merged into one function on the way | — |
| 1.2 Qualified ids | `<key>:<id>` accepted wherever a task id is; links `/p/<key>/tasks/<id>` and `review=<key>:<id>,…`. Plain ids and today's `?ws=` links keep working | 1.1 |
| 1.3 Daemon fan-out | List verbs (`board.get`, `issue.list/ready/search`, `views.*`) work without `root` and return results from every registered workspace, each tagged with its key. Protocol version bump and `rpc.md` update | 1.1 |
| 1.4 Event stream across projects | One event stream that merges every workspace's tail, each event tagged with its key | 1.3 |
| 1.5 Web: Inbox tab | A new Inbox tab beside Review listing tasks across all projects, filterable by project. Requests name their workspace instead of the shared "active" one; the existing pages are unchanged | 1.2, 1.3, 1.4 |
| 1.6 TUI: the same list | The Inbox list and project filter in the TUI (D18) | 1.2, 1.3, 1.4 |
| 1.7 CLI | `tk list --all` and friends; `tk review` and the `tk finish` handoff line accept and print qualified ids, so a review list can span projects | 1.2, 1.3 |
| 1.8 Docs | `architecture.md`, `rpc.md`, `overview.md`, `integrations.md` updated in the same change as each step (AGENTS.md rule) | each step |

Decided by Yuri 2026-11-21: fan-out results stay grouped per project, `{ workspaces: [{ key, path, value }], skipped }` (as built in tasks-xnf5); one shared helper in `@tasks/surface` merges lists for the web app, TUI and CLI (tasks-xvpl).

Choices made inside phase 1 (not architecture; say if any should be yours):
- The registry lives at `$XDG_STATE_HOME/tk/workspaces.json`, defaulting to `~/.local/state/tk/workspaces.json`.
- The new verbs and the tab avoid the name `inbox.*`, which is taken; working name "feed" in code, "Inbox" on screen.

### Phase 2: messaging, viewers, local pull requests

Session autonomy granted by Yuri 2026-11-21 ("be autonomous, don't wait my review, all approved, go till finished"). Open questions in the Inbox thread "tk phase 2: the Plannotator loop" were settled with the orchestrator's recommendations, overridable:
- P1. The loop starts now, alongside the Review move: spike tasks-ds0p first, then task messages and wake; the web chat waits for the Review move.
- P2. TUI notes go onto the task as review comments, and the send wakes the agent (one path for web and TUI).
- P3. Answered by Yuri 2026-11-21 (P1 and P2 confirmed as recommended): tk's TUI copies all of: Markdown annotation with real selection (task descriptions, plans, docs), annotating the agent's last reply from its transcript, diff review with real selection and a/c/d notes, annotating a terminal pane's output, the approve gate, and a `tk annotate <file|task>` launcher an agent runs to open it beside itself. Notes land on the task as review comments; sending wakes the agent.
Epic tasks-eyd0.

All decisions are made; not broken down yet. The web rewrite (D11) is designed first, since the chat and viewers are built in it. The local pull-request work (D13–D17) does not depend on the rewrite and can start earlier, beginning from tasks-8bfm. Started 2026-11-21 (Yuri: build close-merges first, then land step 1.1 and every later step with it); `tasks-8bfm` lands itself by running its own worktree code. First step: a spike that runs a `tk` Claude Code plugin calling `$.prompt.submit`, since D6 depends on it.

## 5. Housekeeping found along the way (not part of this plan unless Yuri says so)

- AGENTS.md's Dolt claim is wrong.
- `rootFrom` is duplicated between the CLI and `@tasks/surface`.

## 6. Feature list

Source: **Y** = asked for by Yuri, **S** = suggested as worth copying. In tk today: **exists**, **partly**, **new**.

### 6.1 Global inbox and navigation

| Feature | Source | In tk today | Note |
|---|---|---|---|
| One window listing work across all projects | Y | new | Depends on D1–D4 |
| Directory as an optional filter | Y | partly | `--directory` exists; the web page holds one project at a time |
| Review list of several tasks, across projects | Y | partly | Works inside one project today |
| Sections by what is waiting: stopped on you, holding up work, waiting on you, new since you looked, quiet | S | new | Plannotator groups rows this way; maps onto task status plus open questions |
| Filters: project, agent, not seen, updated range, pull request, tag | S | partly | tk has status and review filters |
| Search palette across tasks, messages and files | S | partly | `issue.search` exists per project |
| Unread state and a "new since you looked" divider | S | partly | `inbox.read` markers exist for agent runs only |
| Snooze, archive, star, priority | S | new | |
| Bulk select with snooze or archive | S | new | |
| Keyboard shortcuts for rows | S | partly | The Evidence tab has h/l |

### 6.2 Per-task thread (the inbox, attached to a task)

| Feature | Source | In tk today | Note |
|---|---|---|---|
| A thread per task with agent and person messages | Y | partly | Notes and review threads exist; no message kind |
| Message body as markdown with inline pictures | Y | new | No markdown rendering in the task view |
| Mermaid, Graphviz and live HTML blocks in a message | S | new | |
| Question cards: single pick, pick any, free text, Recommended tag, Other, Add note, Skip, Accept recommended | Y | new | |
| "Question n of m" pager and an open-questions count | Y | new | |
| "Stopped" and "Holds up N" badges on a question | S | new | |
| Before / After display for a proposed change | S | new | |
| Superseding a question that no longer applies | S | new | |
| Action cards: Done / Can't do it | S | new | For things only the person can do |
| Reactions on a message (thumbs-up as an acknowledgement) | S | new | |
| Attachments band per message, "Open beside" | Y | partly | Evidence attaches to the task, not to a message |
| Fold earlier messages | S | new | |
| PR rows on the thread | S | partly | tk already records one PR per task |
| Send a reply to another session | S | new | |

### 6.3 Timeline

| Feature | Source | In tk today | Note |
|---|---|---|---|
| Timeline | Y | new | Meaning pending (D9). Not a Plannotator feature |
| Per-task stream of messages, status changes, evidence, verdicts and PR events | S | new | The event log already records all of these |
| Activity chart: threads hour by hour | S | new | Plannotator's closest equivalent |

### 6.4 Reply composer

| Feature | Source | In tk today | Note |
|---|---|---|---|
| One reply bundling words, answers, action results and file comments | Y | partly | Review comments batch on "sent"; no answers or words |
| Draft that autosaves and survives closing ("Draft · 4 comments", Edit draft) | Y | partly | Review threads have an open-then-sent state |
| Attach, drop or paste files; long pastes become attachments | S | new | |
| Slash commands that reference skills | S | new | |
| Full-screen composer | S | new | |

### 6.5 Markdown tool

| Feature | Source | In tk today | Note |
|---|---|---|---|
| Rendered markdown beside the thread | Y | partly | Artifact "doc" view renders markdown |
| Select and Pinpoint input methods (drag text, or click a block) | Y | partly | Block-level gutter only |
| Markup mode: select text, then copy, delete, comment or label | Y | new | Needs text-selection anchors |
| Comment mode: select text, comment directly | Y | new | |
| Redline mode: mark text for deletion | Y | new | |
| Label mode: quick labels such as "Looks good" | S | new | |
| Global comment on the whole file | Y | new | |
| Copy file, download | Y | new | |
| Contents rail / section minimap | Y | new | |
| Comments counter and drawer | Y | partly | Tab counts exist |
| Split and full-screen layout, file stepper | Y | partly | An artifact view exists |
| "As sent" and "current" versions of a file | S | new | Evidence is stored once, at attach time |
| "Earlier comments" already sent | S | partly | Sent threads are kept |
| Threaded replies on a comment | S | exists | Review threads have replies |
| Pictures on a comment | S | new | |
| Editing the markdown itself | — | new | Not in Plannotator. Pending (D10) |

### 6.6 HTML renderer with comments

| Feature | Source | In tk today | Note |
|---|---|---|---|
| HTML attachment rendered as the live page | Y | new | Needs a serving route that allows scripts inside a sandboxed frame; today's blob route blocks them |
| Click an element to pin a numbered comment | Y | new | Plannotator anchors by a unique selector, the element's text and a click point |
| Pins follow the element when the layout changes | Y | new | |
| Comment popover with target chips, picture attach, thumbs-up, Save | Y | new | |
| Text-selection comments inside the page | S | new | |
| Several elements on one comment (shift-click) | S | new | |
| "Unanchored" list when the page changed and a pin no longer matches | S | new | |
| Annotate / Interact toggle (click through the page, or comment on it) | S | new | |
| Comment on the page as a whole | S | new | |
| Comment on a running local app by URL | S | new | |

### 6.7 Other viewers

| Feature | Source | In tk today | Note |
|---|---|---|---|
| Code with line comments | S | exists | The diff island does this |
| Image zoom and region markup | S | partly | Zoom exists; comments are whole-image |
| Video with comments at a moment | S | new | |
| Diagram files with comments on a node | S | new | |
| PDF and other files as a download card | S | new | |

### 6.8 Agent side

| Feature | Source | In tk today | Note |
|---|---|---|---|
| One push tool with actions (send, read, search, resolve) | Y | partly | Every verb is already an MCP tool; no message verb |
| Session and project filled in for the agent | Y | partly | `tk finish --session` is passed by hand |
| Reply wakes the idle session | Y | partly | The pi extension does this for pi; pending for Claude Code (D6, D7) |
| Retry-safe sends (idempotency key) | S | new | |
| Usage rules shipped in the tool description | S | partly | Today they live in AGENTS.md and the tasks skill |

### 6.9 Local pull-request workflow (a task's worktree is the pull request)

| Feature | Source | In tk today | Note |
|---|---|---|---|
| Closing an approved task merges its branch | Y | new | Close only prunes today. Pending D13 |
| Merge strategy: merge commit, squash, rebase | S | partly | Flags exist for GitHub PRs only |
| Sync a task branch with main | Y | new | Pending D15 |
| "Behind by N", "conflicts with main" shown on the task | S | new | As on a GitHub PR |
| Reopen that restores a working branch | Y | partly | Reopen flips status only. Pending D16 |
| Pinned base that moves on sync and reopen | S | new | Fixes the wrong diff after a re-entry |
| PR states on the task: open, approved, changes requested, merged, closed | S | partly | Statuses exist; "merged" is not one |
| Agents told that tk merges and prunes; no manual `git merge` / `git worktree` | Y | new | No text says this today. Pending D17 |
| Detect a task branch merged outside tk | S | new | |
| Prune reliably after merge | Y | partly | Blocked today by any stash in the repo or a diverged main |
| Leftover worktrees flagged automatically | S | partly | Only via `tk worktree clean` |
| Draft state, before ready-to-review | S | partly | `in-progress` plays this role |
| Merge blocked while review comments are unresolved | S | new | GitHub's "required conversations resolved" |
| Merge blocked until checks pass | S | new | Checks would be the project's own test command |

### 6.10 TUI counterparts

The verdict per feature is in section 2.7. Features with a different shape in the terminal:

| Feature | TUI counterpart | Source |
|---|---|---|
| Markdown annotator | Block cursor with word / sentence extension | Y (parity asked; shape from exploration) |
| HTML viewer | Pinned-comment list with reply, plus a link to the web viewer | Y |
| Image regions | Region list beside the image | S |
| Video comments | Timed comment list plus a link | S |
| Code line comments | Line cursor in the diff view | S |

### 6.11 Seen in Plannotator, not proposed

Board with cards and initiatives (tk already has its own board), routines on a schedule, guided reviews, Shape boards, phone pairing and tailnet publishing, linked machines, agent faces and renaming, decision statistics with CSV export, onboarding tour. Say so if any of these should move into the list.
