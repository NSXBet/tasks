---
title: "Testing"
order: 6
---
# Testing Patterns

**Analysis Date:** 2026-11-12

## Test Framework

**Runner:**
- Bun's test runner (`bun test`, Bun ≥ 1.3 via `packageManager: "bun@1.3.x"` in `package.json`). There is no `bunfig.toml` and no `vitest.config.*`.
- Test imports are split: most packages import `{ describe, expect, it, afterEach }` **from `'vitest'`** (vitest ^4.0.16 is a devDependency in the root `package.json`; the API is resolved by `bun test`), while TUI tests (and `packages/web/test/review.test.ts`) import **from `'bun:test'`** (`packages/tui/test/app.test.tsx`, `taskview.test.tsx`). Match the existing imports of the file you extend.
- TypeScript `^5.9.3`, `bun-types` for runtime types.

**Run Commands (root `package.json`):**

```bash
bun test packages/*/test/*.test.ts          # full suite — the CI command (.github/workflows/build-binaries.yml)
bun run test                                 # root script: bun test --timeout 15000 (every *.test.* under the repo)
bun run test:sqlite                          # bun run --filter @tasks/sqlite test
bun run test:cli                             # bun run --filter @tasks/cli test
bun run test:tui                             # bun run --filter @tasks/tui test (adds --timeout 15000)
bun run check                                # tsc --noEmit per package, dependency order
```

**Critical quirk:** per-package test scripts are `bun run build && cd ../.. && bun test packages/<pkg>/test` — they (a) build first and (b) run with **repo root as cwd**. Adapter tests import compiled output (`import { FileAdapter } from '../dist/index.js';` in `packages/file/test/file.test.ts`), while domain/application tests import from `'../src/index.js'`. Always run package tests from the repo root.

## Web app tests (`packages/web-app`)

The new web app is tested with **Vitest** (jsdom + Testing Library), not `bun test`: `bunfig.toml` sets `pathIgnorePatterns = ["packages/web-app/**"]`, so the root `bun test` skips it. Run `bun run test:web-app` (`vitest run` in the package). Tests live in `packages/web-app/test/`: the RPC client against a stubbed `fetch` (envelope, project header, error mapping, a conformance check that every method in `RpcContract` is in the server's `verbNames()` — needs `@tasks/rpc` built), the task view per section (`shell` — `/review` redirect with bundle order, selection and the empty state; number keys, sidebar toggle, palette rows, stop, project picker, task modal —, `task-column`, `task-head`, `task-main` — tabs, Evidence, Comments, keys —, `task-verdict`, `task-rail`, `bundle`, `live-review`) over a fake `/api/rpc` (`task-helpers.tsx`), the router with a memory history (project key in the address → task title fetched with the right header; shell links), the live channel with a fake WebSocket (invalidation by project, `review` frames, reconnect, the review toasts), List, Board, Graph and Insights with the search box, filter bar, new-issue dialog and keys (`views`), the Inbox (`inbox-model.test.ts`: the shared grouping from `@tasks/surface/inbox` — group order, Stopped / Holds up / waiting / new / sent / quiet, one row per task across projects, read markers, the filter —, the body split around question blocks, card drafts (picks, Other, Skip, Accept recommended) and the one `message.answer` payload; `inbox-page.test.tsx`: rows and groups across projects with the all-projects header, `/p/<key>/inbox` filtered and the filter switching, a thread with its cards and one Send with every answer and the note, a ready-to-review row opening the Review screen), and the review screens (`test/review-*.test.ts[x]`: thread cards, composer payloads, send, the diff page's keys, edit mode and its deferred refresh, the diff modal's keys and legend, file/doc/evidence views, the image viewer's keys, wheel and delete; `@pierre/diffs/react` is replaced by a stand-in in `test/pierre-stub.tsx` because jsdom does not render its shadow-root elements). **Playwright** (`bun run --filter @tasks/web-app e2e`, config `packages/web-app/playwright.config.ts`, specs `e2e/*.e2e.ts`) runs a few main flows against a real `tk web`; it starts one on a spare port from the repo unless `TK_E2E_URL` points at a running instance, and needs the app built (`bun run --filter @tasks/web-app build`) and browsers installed (`bunx playwright install chromium`). The flows share one throwaway workspace (`e2e/workspace.ts`, built with the real `tk` CLI: a git repo with two ready-to-review tasks that carry evidence, one in-progress task with a worktree, a committed change and a PNG as evidence, and two ready-to-review tasks with a worktree and a committed file each, `TK_E2E_BUNDLE`, for the bundle flow); `TK_E2E_URL` targets a running instance instead (only the smoke test runs then). Specs: a smoke test (the shell loads and the List link opens `/legacy/list`), `review-flow.e2e.ts` (open a task in a bundle, comment on its evidence, approve and land on the next), `review.e2e.ts` (open the diff, comment on a line, reply, add a file comment, resolve, send to the agent) and `review-bundle.e2e.ts` (the old link `tk review a b` prints, `/tasks/<a>?review=a,b&ws=<root>`, redirects to `/p/<key>/tasks/<a>?review=…`; Diff tab, comment on a line, send to the agent, `✓ approve → next` lands on the second task with the tally following; `/review` and `/review?review=b,a` replace themselves with the first reviewable task's diff page, in bundle order; key `5`; Enter opens the task modal, Esc closes it), and `inbox.e2e.ts` (an agent `tk ask --session` with two questions in the e2e workspace and a `tk say` in a second temp project made by the spec: both show in the Inbox, the second one live over `/ws`; the project filter narrows; Accept recommended, a pick, a note and one Send; the task's message is answered with one reply and `tk deliveries --session` lists the `answer` — run against a daemon in a temp `TK_RUNTIME_DIR`, never the person's own; the task page shows the same Messages; `TK_E2E_SHOTS=<dir>` saves screenshots). `playwright.config.ts` starts `tk web` on a spare port (`TK_E2E_PORT`, default 21981) over that workspace.

## Review screen parity

**The legacy page is deleted (tasks-7qda).** Both parity lists below were ticked before `app.html`, the review island, `/legacy/*` and the REST routes only they used were removed; file and line references into `app.html` point at git history (the commit before tasks-7qda). `.planning/review-inventory.md` listed everything the legacy page did for Review; the port (tasks-rmvi: tasks-tdta task view, tasks-5ogj review screens, tasks-icrt shell and flip) is ticked against it here. `[x]` done in the new app, `[~]` decided otherwise (the decision is cited), `[ ]` not done (why). Behaviour is covered by the Vitest suites above and the Playwright specs; ticks for the task view and the diff, file, evidence and image screens come from those suites.

**Routes (inventory 1).** [x] `/review` (replaceState to the full diff page of the selected reviewable task, else the first; unknown selection falls back to the first; `?review=` uses the bundle order and may name other projects; "no reviewable issues — …" empty state; the project is the address's, else the one `tk web` serves). [x] `/tasks/<id>`, `/diff[?file=]`, `/file?path=|?evidence=` as `/p/<key>/tasks/<id>…`. [x] `?review=a,b,c` on any route (task view TASKS column; the bundle rides on the diff and file pages' links). [~] `?ws=`: the project key is in the address (W10); old `?ws=` links redirect through `pageRedirect` and still settle the served workspace behind the `Sec-Fetch-Site` guard. [x] `?task=<id>` modal over the current view (history entry marked `modal`). [x] Qualified forms (`/tasks/<key>:<id>`, `/p/<key>/…`, `review=<key>:<id>,…`; entries of other projects stay qualified for the new app). [x] Page title `tk web · <view>` and the live dot (`live: <state>`).

**2.1 Shell.** [x] 1 sidebar toggle (`\`, Ctrl/Cmd+B, `tk.web.sidebar`, closed by default ≤900px, click on main closes the drawer). [x] 2 number keys: `1`..`4` open List, Board, Graph, Insights (`/p/<key>/…`), `5` Review, `6` Inbox (`/inbox`, all projects). [x] 3 palette. [x] 4 palette rows by task state. [x] 5 search box and filter bar (see List, Board, Graph, Insights parity below). [x] 6 `⏻ stop` (two clicks within 4 s, stopped overlay with reload). [~] 7 workspace picker: lists the registry's projects and opens `/p/<key>/review`; no `POST /api/open` repoint (W10). [x] 8 toast (2.6 s, red errors; live toasts for ready-to-review, approved, rejected, notes, new review comments and "N review comment(s) sent"). [x] 9 actor. [x] 10 `❐ task` / `± review` door links (task modal, the review queue, list rows and board cards).

**2.2 Diff page.** [x] 1 empty states. [x] 2 remount only on `diff\0<id>\0<file>`. [~] 3 host props: React props (`project`, `issueId`, `initialFile`, `onOpenFile`, `embedded`) instead of the island's mount options (W7). [x] 4–5 loading, error + retry, no-branch, no-changes states, breadcrumbs. [x] 6 header chips. [x] 7 comments header. [x] 8 `send to agent (N)` and `SentPanel`. [x] 9 file list. [x] 10 file bar. [x] 11 `@pierre/diffs` with live themes and content-keyed cache. [x] 12–19 inline composer, location chips, status pills, lifecycle, prefix stripping, edit, reply, draft card. [x] 20 keys. [x] 21 edit mode. [x] 22 live refresh. [x] 23 footer hint.

**2.3 Diff modal.** [x] 1–9, with the decided latent bug 1: the legend lists `C`, not `c`.

**2.4 Task view.** [x] 1–8 TASKS column and bundle (the review-filter rules come from `@tasks/domain/review-record`: one implementation, tested in `domain/test/review-record.test.ts`; the legacy copy and its test were deleted with the old page). [x] 9–12 top. [x] 13–17 main tabs and one diff instance at a time. [x] 18–26 Evidence. [x] 27–31 Comments. [x] 32–38 verdict. [~] 39 doors: the web door is `<origin>/p/<key>/tasks/<id>` instead of `/tasks/<id>?ws=…` (decided deviation; the old form redirects). [x] 40–45 rail. [x] keys: `t`, `[`/`]`, `h`/`l`, Esc, and Enter opening the task modal.

**2.5 File view, 2.6 Evidence view, 2.7 Image viewer.** [x] all items. [~] 2.7 item 4 per the decided latent bug 2: the viewer's comment box writes a review thread on the image.

**2.8 Task modal.** [x] attachments, doors, comments line, issue comments with `evidence:` rendering, comment box (`issue.comment`), status, priority, title and description (`issue.update`), plus assign, archive/unarchive, `+ sprint` / `− sprint` and clickable blockers.

**3 Data and endpoints.** [x] every review route is a verb over `/api/rpc` (W9); blobs stay a REST route; the new app reads `/ws` with `review` frames (not SSE); `/api/status`, `/api/stop` and the blob route stay REST. [~] `board.get` carries no `harnesses`; the agent line reads the record's harness only.

**4 Things a port could silently drop.** [x] 1–16, checked in the sections above (URL as state, keyboard rules with `composedPath()[0]` and dialogs, drafts, single-flight send, security headers on blobs, native `confirm()`, toast rules, theme).

## List, Board, Graph, Insights parity

`packages/web/src/app.html` (the legacy page) listed everything these screens did; the port (tasks-9xvs) is ticked against it here, line numbers are `app.html`'s. `[x]` done in the new app, `[~]` decided otherwise (the decision is cited), `[ ]` not done (why). Covered by `packages/web-app/test/views.test.tsx` (Vitest), `packages/web-app/e2e/views.e2e.ts` (Playwright, a real `tk web`) and `packages/web/test/webapp.test.ts` (redirects). All data goes through `/api/rpc` (`board.get`, `issue.create`, `issue.update`, `issue.comment|claim|archive|unarchive`, `sprint.add|remove`): no verb was added, `VERBS_VERSION` is unchanged; the REST routes (`/api/board`, `/api/issue*`, `/api/sprint/*`) were removed with the old page (tasks-7qda).

**Routes.** [x] `/p/<key>/list|board|graph|insights` (L1725 `switchView`; the address is the view, reload and back are honest). [x] `pageRedirect` rows `/list|/board|/graph|/insights` go to them (query kept, `ws` settled), unbuilt every page route answers `503` with the build command. [x] `?task=<id>` modal over any of the four. [x] page title `tk web · list|board|graph|insights` (L1720).

**Shell (L603-640, L1673-1773).** [x] search box in the top bar (L608, L1773): terms ANDed over id, title, labels, assignee, case-insensitive; the text survives view switches. [x] `/` focuses it, Esc blurs. [x] `＋ New issue` button and `n` (L2205). [x] `1`..`4` switch views (L2200-2203). [x] sidebar links with counts: List = all, Board = not closed, Graph = with dependencies, Review = reviewable; Insights none (L1685-1690). [x] active item highlighted. [x] palette rows `new issue` and `search issues` (L2111-2112) and `go to List|Board|Graph|Insights`. [x] Enter on the selected row/card opens its modal unless a link or button has focus (L2209). [~] workspace picker `POST /api/open`: replaced by the project picker (W10), as in the Review move.

**Filter bar (L1674-1684).** [x] chips All, Open, In progress, Review, Closed, Icebox with counts, shown on List, Board and Insights only (not Graph). [x] Icebox shows only archived, every other chip hides archived (L755 `matches`). [x] search and chip compose.

**List (L848-870).** [x] one row per visible issue: glyph (`✓` closed, `⛔` blocked, `▶` in progress, `👀` review, `⚡` otherwise), id, title, status chip, assignee, age. [x] row click selects and opens the modal; Enter/Space on a focused row too (row is a div with `role=button`, holds real links). [x] row `title` = `tk review <id>`. [x] `❐ task` / `± review` door links on each row (dimmed `.off` without branch and base, with the `tk work <id>` hint; inventory 2.1 item 10), clicks do not bubble to the row, modifier-clicks keep the browser's behaviour. [x] closed rows dimmed, selected row highlighted. [x] empty state "no issues match".

**Board (L775-846).** [x] columns Open, In progress, Review, Closed (+ a `parked` column for other statuses, shown only when one is visible) with counts and status dots. [x] card: id, priority chip, age, title, assignee, up to two labels and `+N`, blocker flag `⚠ N blocker(s)` (click opens the first blocker), `tk review <id>` plus the door links. [x] click opens the modal; selected, blocked (red edge) and closed (dim) styling. [x] drag a card onto a column: optimistic move, `issue.update {id, status}`, toast `<id> → <Status>`, rolled back with a red toast on failure; same-column drop does nothing; drop highlight. [x] per-column `+` (not on Closed) opens the new-issue dialog preset to that status. [x] empty column "drop here".

**Graph (L887-908).** [x] centre = selected task, else the first not-closed, else the first; "▲ blocked by" and "▼ blocks" lists with `├─`/`└─` stems; empty lines "nothing blocks X" / "X blocks nothing"; metrics `deps N · dependents M`; a node click re-centres (selects it); "no issues yet" empty state. [x] not filtered by the filter bar or the search box (as before).

**Insights (L910-930).** [x] Ready now (not closed, not blocked; priority then newest; first 8; age), Blocked (first 8 with `⛔ N`), Health (`N% done`; open, in progress, in review, total). [x] rows open the modal. [x] the filter bar and search box apply (as before).

**New-issue dialog (L2062-2085).** [x] title, status (Open, In progress, Review), priority (P0..P3, default P2), Create issue / Enter; empty title creates nothing; `issue.create {title, priority}` then `issue.update {status}` when not Open; selects the new issue, toast `created <id>`; Esc and ✕ close. [x] focus in the title.

**Task modal and the rest.** [x] already ported (2.8). [~] sprint start/close: the legacy page has no screen for them (only `+ sprint` / `− sprint` in the modal, ported); the verbs `sprint.start|close` exist for other clients (the REST routes `/api/sprint/start|close` were removed with the old page), nothing was lost. [x] live refresh: every event of the project invalidates `["rpc", <key>]`, so the four screens follow `/ws` without polling; toasts as in the Review move.

**Data.** [x] `/api/board` (removed) was `board.get` over `/api/rpc` with the `x-tk-project` header; no `/api/*` REST route is read by these screens.

## Test File Organization

**Location:** separate `test/` directory per package, not co-located: `packages/<pkg>/test/<unit>.test.ts`. TUI tests use `.tsx` (`packages/tui/test/app.test.tsx`).

**Inventory:** `domain/test/{issue,review-record,changes-card,pr-record}.test.ts`, `application/test/ports.test.ts`, `sqlite/test/sqlite.test.ts` (+ `claim-worker.mjs` helper), `postgres/test/postgres.test.ts`, `file/test/file.test.ts`, `workspace/test/workspace.test.ts`, `git/test/{adapter,changeset,concurrency,hooks,merge,porcelain,prune,rebase,resolver,runner,sync}.test.ts`, `surface/test/{surface,runtime,watch,status-runs,sessions,finish,changeset,changeset-freeze,changes,commit,merge,pr,prune,review-comments,leases,events-derive,events-log,events-read}.test.ts`, `cli/test/{tk,presentation,update,runtime-inbox,agents,hooks,work,close-land, sync,finish,changes,comments,pr,watch,events,doors,show-changeset,review-record-verify,onboard,contract,daemon,leases,install-version,binary}.test.ts` (+ `fixtures/gh`), `daemon/test/daemon.test.ts`, `review/test/{headless-smoke,review-comment-store,show-review}.test.ts` (+ `helpers/`), `tui/test/{app,boot,image-size,events,routes,frozen-source,inbox,review,review-edit,review-filter,review-selection,taskview}.test.tsx|ts` (`inbox.test.tsx`: a real in-process daemon and two temp projects; `tk ask` / `tk say` write the messages, the TUI groups them, a card is answered and sent with one `S` and `tk deliveries --session` (spawned async: the daemon lives in the test process) lists exactly one `answer`; skip and Other; a live message; the task view's Messages tab; each key is followed by a short sleep so the frame lands before the next) (+ shared `fixtures.ts`, `wait.ts`) + `smoke.ts` / `review-smoke.ts` / `taskview-smoke.ts` (pty E2E), `web/test/{server,webapp,guard,taskview,review,live,events,edit-loop,bind}.test.ts` (`webapp.test.ts`: the app at `/`, `503` with the build command when it is not built, old-link and `/legacy/<x>` redirects, the removed old-page routes answering 404, `x-tk-project` on `/api/rpc` (and `x-tk-project: *`: rootless fan-out envelope, `message.inbox` with `all`/`answered`, `root_invalid` for a rooted-only verb), the `/ws` channel (and the cross-project stream: an event written by the CLI in a registered project the server never opened arrives tagged with its key); most web tests start the server with `appDist: null` so the result does not depend on whether the new app was built), `web-app/test/{rpc,router,live,views,…}.test.ts[x]` (Vitest, see below), `beads/test/beads.test.ts`, `pi-extention/test/{entry,inbox}.test.ts`, `terminal-image/test/terminal-image.test.ts`; `packages/lua` runs its own lune suite (`bun run --filter @tasks/lua test`).

## Test Structure

**Suite organization** (`packages/domain/test/issue.test.ts`, `packages/workspace/test/workspace.test.ts`):

```typescript
import { afterEach, describe, expect, it } from 'vitest';

describe('@tasks/workspace config', () => {
  it('reads a missing config.json as empty rather than failing', async () => {
    const dir = tasksDir();
    expect(await readWorkspaceConfig(dir)).toEqual({});
  });
});
```

- `describe` labels read like scope names: `'tk-compatible issue domain'`, `'application contracts'`, `'@tasks/workspace config'`.
- `it()` bodies are dense one-liners or short blocks with several expects; each `it` starts with a behavior statement ("round-trips prefix and storage through config.json", "rejects an unknown backend rather than silently ignoring it").
- TUI tests use `test()` instead of `it()` and wrap rendering in `try { ... } finally { ... }` cleanup.

## Fixtures and Factories

**Temp workspace helper — the standard setup/teardown pattern** (`packages/surface/test/surface.test.ts`, `packages/cli/test/tk.test.ts`, `packages/workspace/test/workspace.test.ts`):

```typescript
const workspaces: string[] = [];
function workspace(): string { const value = mkdtempSync(join(tmpdir(), "tk-surface-")); workspaces.push(value); return value; }
afterEach(() => { while (workspaces.length) rmSync(workspaces.pop()!, { recursive: true, force: true }); });
```

Real filesystem in temp dirs — never mock `fs`.

**Domain fixture factory** (`packages/sqlite/test/sqlite.test.ts`, `packages/file/test/file.test.ts`):

```typescript
const createdAt = new Date('2025-01-01T00:00:00.000Z');
function issue(id: string, patch: Partial<Issue> = {}): Issue {
  return IssueSchema.parse({ id: issueId(id), title: 'Task', /* ...full base... */ ...patch });
}
```

Full-valid base object + `Partial<Issue>` patch, parsed through the real Zod schema. Copy this for new fixtures.

**Injected clock:** adapters take `now: () => at` so timestamps are deterministic (`new FileAdapter({ dir, now: () => now })`, `packages/file/test/file.test.ts`).

## Mocking

**Framework:** hand-rolled fakes only — no `jest.mock`, no `sinon`, no mocking library.

**Hand-written client fake** (`packages/postgres/test/postgres.test.ts`):

```typescript
class MockClient { calls: Call[] = []; queue: Reply[] = []; /* records queries, scripts replies */ }
// passed in as: new PostgresAdapter({ client: client as never, now: () => at })
```

- Record calls, queue canned replies, assert on captured SQL (`expect(text(client)).toContain('FROM public.schema_migrations')`).

**Fake gh** (`packages/cli/test/fixtures/gh`, used by `packages/cli/test/pr.test.ts` and `finish.test.ts`): a POSIX `sh` script that stands in for the GitHub CLI so `tk pr` tests never reach GitHub.

- Copy it to a temp `bin/gh` (mode 0755) and put that directory first on `PATH`; blank `TK_GH`, `GH_TOKEN` and `GITHUB_TOKEN` in the child env so the real gh and real credentials are never used.
- `FAKE_GH_LOG=<file>` appends each argv line (`pr view 7 --json number,url,state`, `pr merge 7 --squash`, …) — assert on the exact gh calls, or that a read-only command adds no line.
- `FAKE_GH_DIR=<dir>` holds the PR state (`<dir>/state`: `OPEN` / `CLOSED` / `MERGED`, written by `pr create|close|merge`); write it directly to simulate a remote change. `<dir>/existing` makes `pr list` report an open PR #7 (adoption). `FAKE_GH_FAIL=1` exits 4 with `gh: authentication required`.
- `origin` is a temp bare repo (`git init --bare`), so `tk pr create`'s push is real but offline; `git ls-remote origin <branch>` proves close/merge kept the branch.
- Unit tests of `gh.ts` / `operations/pr.ts` (`packages/surface/test/pr.test.ts`) skip the binary and pass a fake `ProcessRunner` that records argv.

**What to mock:**
- Storage client seams (pg client), clocks, ID generators — the application ports in `packages/application/src/ports/`.
- For pure schema/codec code (`packages/domain`), mock nothing — parse and assert.

**What NOT to mock:**
- The filesystem (use `mkdtemp` temp dirs).
- The CLI binary: `packages/cli/test/tk.test.ts` spawns the real executable — `Bun.spawnSync([process.execPath, join(process.cwd(), "packages/cli/src/tk.ts"), ...])` — and asserts on the JSON envelope `{ error: { kind, message } }` and stdout output. Follow this pattern for new CLI commands.
- The renderer for TUI (see below).

## TUI Testing (three tiers)

1. **Headless render tests** (`packages/tui/test/app.test.tsx`, `boot.test.tsx`, `taskview.test.tsx`, `review-filter.test.tsx`, `review.test.tsx`): `testRender` from `@opentui/react/test-utils` + `mockInput.pressKey()` + `await setup.waitForFrame((value) => value.includes("blocked by"), { maxPasses: 40 })`, asserting `expect(frame).toContain(...)`. Tests boot a real store over a temp workspace (`openTuiStore`, `attachEvidenceUow` from `@tasks/surface`); there is no fixture board — the review and task-view tests seed scratch git repos (shared helpers in `packages/tui/test/fixtures.ts`). Run via `bun run test:tui` (15s timeout).
2. **Unit tests** for pure helpers: `packages/tui/test/image-size.test.ts`.
3. **Real-pty smoke** (`packages/tui/test/smoke.ts`): tmux-driven E2E — seeds an issue through the real CLI, drives the real TUI with keys, `capture-pane` assertions. See the team skill `.agents/skills/tui-testing/SKILL.md`: interactive verification happens in a Herdr pane, VHS tape runs (`run.tape`) produce print evidence saved to `.agents/tests/tui-test-<issue-id>/`. Do not mock the renderer; the frame is the product.

   **Review probe** (`bun packages/tui/test/review-smoke.ts`): the same tmux harness over a scratch git repo. It runs `tk init` / `tk create` / `tk work`, then drives the real `tk review <id>` end to end. It checks that the view opens over the tk-derived diff and shows the `watching worktree — re-derives as commits land ●` line, that a commit from a second process re-renders it with no key, that `/ live ↵` file search selects the new `src/live.ts`, that `,` navigates back to the first changed file, and that `2` / `1` switch the diff to split and back to unified in place (the frame keeps `tk/<id>` and never shows the list view). A `]` `e` inline edit saved with `ctrl+s` must land in the worktree file. It then writes a `c` comment that a fresh `tk show <id>` lists under `REVIEW (1)`, checks that a branchless task shows `no branch yet — run tk work`, and quits that last session with a plain `q` (9 checks). It needs `tmux` and `git`, uses its own tmux socket and a per-pid session name, and removes both the tmux server and the scratch repo on every exit path. It is not a `*.test.*` file, so `bun test` never collects it.

   **Task-view probe** (`bun packages/tui/test/taskview-smoke.ts`): the same harness over a scratch repo with `tk work` and one uncommitted worktree edit. It launches the real TUI binary (`packages/tui/src/main.tsx <scratch>`) at 140×40, presses `5`, and checks that the task view leads with `◧ v open diff` and `ARTIFACTS`, that the rail shows `SESSIONS │ CHANGES │ WORKSPC │ MINIMAP` with an `a.ts` row carrying the needs-review `●`, that `shift+Tab` switches the rail panel (WORKSPC shows `host`), and that after `tmux resize-window -x 90` the `[ worktree … ]` chip stays while the rail is gone, then (back at 140 columns, with a PNG attached as evidence) that `Enter` on the CHANGES `a.ts` row opens the diff modal (`f ⤢ full view`) over the task, that `f` expands to the full diff view (stats line `· +1 −1`), and that `]` past the last hunk stays on the file (evidence is not in the diff flow). Back in the task view, the Evidence tab shows `EVIDENCE · 1` with the `▣ evidence:` caption row, `J` + `o` on the evidence artifact opens the artifact view in `EVIDENCE` mode with its `▣ evidence:` row, `Escape` returns to the task view, `j` + `o` on the CHANGES `a.ts` row opens a `CODE` file view with numbered lines (`1 │ export const a = 2…`), and a `c` line comment typed there is read back off the record by a spawned `tk show <id>`. Finally two more working tasks are created and the pane resized to 160 columns: the left `TASKS` column lists all three, `]` switches the task view to the next row and `[` back, and a `]]` burst sent in one `send-keys` write moves two rows (13 checks; prints `N passed, M failed`, exits non-zero on any failure).

## Headless review smoke

Proves the review component opens a tk-derived diff of any repo from plain node, with no TTY. The patch always comes from `gitDiffPatch` in `@tasks/git`; the review package never spawns git. `@tasks/review/headless` (`packages/review/src/headless.ts`) is the git-free, OpenTUI-free, store-free entry: `changesetFromPatch`, `createHunkDiffFilesFromPatch`, `countHunkDiffStats`.

```bash
# in-process + bundled-for-node smoke over a scratch repo
bun test packages/review/test/headless-smoke.test.ts

# against any repo: prints {repoRoot, base, head, files:[{path, additions, deletions}], additions, deletions}
bun run --filter @tasks/git build   # node resolves @tasks/git to dist
bun build packages/review/scripts/headless-smoke.ts --target=node --outfile /tmp/smoke.mjs
node /tmp/smoke.mjs <repo> [--base <rev>] [--head <rev>]
```

Without `--head` the working tree is diffed (uncommitted work counts); without `--base` the base is the merge-base with the default branch, else `HEAD`.

## Test Types

**Unit:** domain schemas/codecs (`packages/domain`), workspace config (`packages/workspace`), pure helpers.
**Contract:** application port shapes + `expectTypeOf` type-level assertions (`packages/application/test/ports.test.ts`).
**Integration:** adapters over real SQLite file / temp dir (`packages/sqlite/test/sqlite.test.ts`, `packages/file/test/file.test.ts`), including migration history and checksum-mismatch rollback (`packages/postgres/test/postgres.test.ts` against `MockClient`).
**Subprocess E2E:** CLI via `Bun.spawnSync` against the real `tk.ts` (`packages/cli/test/tk.test.ts`, and the task → review suites `work`, `finish`, `changes`, `comments`, `pr`, `watch` over scratch git repos).
**Compiled-binary guard:** `packages/cli/test/binary.test.ts` builds `tk` with the release flags (`bun build --compile --minify --sourcemap=none`, host target, ~1s) into a temp dir and drives it there: `tk skill`, `tk skill path`, `tk skill install --install <tmp>`, `tk skill status`, `tk onboard` / `install` / `check`, the doctor `Installs:` row and the `tk prime` stale warning, asserting the installed skill and block are byte-identical to what the dev path writes. HOME and `XDG_CACHE_HOME` are temp dirs. `build-binaries.yml` repeats the smoke on the real linux-x64 artifact.

**Contract drift guard:** `packages/cli/test/contract.test.ts` checks the workflow contract across `tk onboard`, `tk prime` and every SKILL.md copy (see [Agent injection](#agent-injection--the-workflow-contract)).
**E2E smoke:** TUI via tmux (`packages/tui/test/smoke.ts`).

### Tests that spawn `tk watch` or tail the log

`packages/cli/test/watch.test.ts` and `packages/pi-extention/test/inbox.test.ts` run real waits on `fs.watch` and the OS clock, so no fake timer applies. Rules:

- One temp workspace per test (`mkdtemp` + `tk init`), removed in `afterEach`. Never write to the repo's own `.tasks/`.
- Pass every spawned child an explicit env without `TK_SESSION`, `PI_SESSION_ID` and `TK_EVENTS`. The default watch subscriber derives from `TK_SESSION`, and the event envelope's `session` (which the pi inbox uses to drop its own writes) comes from it too. Set it explicitly per actor when a test needs one (e.g. `TK_SESSION=s-review`).
- Give every `--until` a short `--timeout`, and every in-process wait (`tasks_wait`) a short `timeoutMs`.
- Kill spawned watchers in `afterEach` (`SIGKILL`); in-process tails (the pi inbox, `tasks_watch_start`) are stopped by firing `session_shutdown`.
- Wait with polling helpers and explicit deadlines (5 s), not fixed sleeps, when asserting that something arrives; a fixed short sleep is fine when asserting that nothing does.

### Tests of filesystem watchers under load

Native recursive `fs.watch` (FSEvents on macOS) has no scan-ready event: the call returning is not the stream delivering, and a change made before it is live is never reported. A fixed `settle` sleep or a one-shot mutation therefore passes alone and fails when the machine is loaded (parallel test files). Rules:

- Wait on the thing that proves readiness, not on a delay. `startWebServer` returns `watchersReady()`, which queues one more worktree/branch-ref sync pass and resolves when it is done; `packages/web/test/live.test.ts` awaits it (`settle(server)`) before touching the worktree. Await frames with a generous deadline (15 s): it only costs time on failure.
- For a backend with no ready signal (`packages/review/src/core/watch/observer.fs.test.ts`), start with a warm-up mutation repeated until the first event arrives, then drain its trailing events; or, where the observer must re-attach (a missing root recreated), repeat the recreate-and-write cycle until an event shows it is watching again.
- Bound every wait on its own (`WAIT_MS`) and raise the per-file default test timeout (`setDefaultTimeout`) so a multi-step test is not cut off by bun's 5 s default; a fixed sleep is fine only to assert that nothing happens.
- Prove a fix by running the file repeatedly and in parallel: `for i in $(seq 10); do bun test --timeout 60000 <file>; done`, plus 6 to 8 copies at once.

## Assertion Patterns

**Result envelopes** (`packages/application/test/ports.test.ts`):

```typescript
const failure: Result<number> = err({ kind: 'not_found', resource: 'issue', id: 'tk-5au' });
expect(failure).toEqual({ ok: false, error: { kind: 'not_found', resource: 'issue', id: 'tk-5au' } });
```

**Schema rejection (forward-compat guards):**

```typescript
expect(IssueSchema.safeParse({ ...wire.run, startedAt: new Date('2024-12-31') }).success).toBe(false);
expect(() => runId('018f0e40-...')).toThrow();
await expect(readWorkspaceConfig(dir)).rejects.toThrow();
```

**Async:** plain `async/await` on promise-based APIs; no fake timers observed.

## Coverage

**Requirements:** none enforced; no coverage tooling configured.

---

*Testing analysis: 2026-11-12*

- **Machine state isolation.** The repo's `bunfig.toml` preloads `test-setup.ts`, which gives every run its own machine-level state so no test (or spawned `tk` child) touches the user's real tk: `TK_STATE_DIR` (workspace registry) and `TK_RUNTIME_DIR` (the `tkd.sock` directory, a short `tkr-*` temp dir because unix socket paths cap at ~104 bytes) point at per-run temp dirs, and `TK_WEB_PORT` is a free ephemeral port so `tk web` never binds or probes the live 21579. The preload sets them at load time, before any child spawns; code that spawns with an explicit `env` must pass them through (`{ ...process.env }`). Tests of the registry itself pass an explicit `env`. `Bun.spawn`/`spawnSync` called without `env` hand children Bun's *original* environment (not runtime `process.env` assignments), so the preload also defaults those calls' `env` to the live `process.env`; without that, spawned `tk` children wrote the real registry and found the live daemon. Tests that need a separate daemon set `TKD_SOCKET` or `TK_RUNTIME_DIR` explicitly. `packages/cli/test/registry-guard.test.ts` fingerprints the real registry (safe if absent), spawns `tk` with no explicit env, and asserts the real file is unchanged; `packages/cli/test/isolation.test.ts` guards the daemon side: a stand-in live daemon on a foreign runtime dir survives the CLI daemon tests. As defence in depth, `recordWorkspace` ignores temp-dir roots unless `TK_STATE_DIR` is set. Never start, stop or probe the real daemon or port 21579 from a test.
