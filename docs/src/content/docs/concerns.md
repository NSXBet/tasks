---
title: "Concerns"
order: 8
---
# Codebase Concerns

**Analysis Date:** 2026-11-12

## Tech Debt

**Monolithic CLI dispatcher:**
- Issue: `packages/cli/src/tk.ts` is a single ~1,770-line file holding arg parsing helpers, workspace discovery, backend config, and the entire command dispatch tree (a long nested if/else chain on `command`). Every new subcommand grows this file. It also imports from nearly every package, making it the de-facto god module.
- Files: `packages/cli/src/tk.ts` (~1,770 lines), `packages/cli/src/presentation.ts` (~910 lines, every formatter for every command)
- Impact: High merge-conflict surface; hard to locate command logic; presentation and dispatch are interleaved (`value = issueWire(issue); human = () => confirmation(...)` patterns repeat per command).
- Fix approach: Split dispatch into per-command modules (e.g. `commands/issue.ts`, `commands/run.ts`) exporting a table of `{ name, isWriter, json, human, run }` handlers that `tk.ts` iterates; move formatter pairs alongside their commands.

**Densely written SQL adapters:**
- Issue: `packages/sqlite/src/index.ts` and `packages/postgres/src/index.ts` use a one-line-minified style (multi-statement methods on single lines, e.g. `index.ts:52-64`), unlike the readable `packages/file/src/index.ts`. Methods are hard to review and diff.
- Files: `packages/sqlite/src/index.ts`, `packages/postgres/src/index.ts`
- Impact: Review friction; a typo in a long one-line try/catch is easy to miss; both adapters must stay feature-parallel with `file`.
- Fix approach: Reformat to the `file` adapter's style (one statement per line, doc comments on ports) without changing logic; consider a shared migration-history implementation (`validate_history` logic is copy-pasted in both adapters at `sqlite/src/index.ts:53` and `postgres/src/index.ts:46`).

**Duplicated board/blocked/ready logic between TUI and watch:**
- Issue: "What is blocked/ready/counts" is implemented twice: pure helpers in `packages/tui/src/store.ts` (`isBlocked`, `unblockGains`, `detectCycles`, counts via `loadBoard`) and independently in `packages/surface/src/watch/core.ts` (`boardCounts`: `blockedIds`, `WatchCounts`). Both now refresh from the event log (`.tasks/events.jsonl`): the TUI tails it with `tailEvents` and reloads the board per event burst; `runWatchLoop` reads it too.
- Files: `packages/tui/src/store.ts`, `packages/surface/src/watch/core.ts`
- Impact: The two counters can drift when a status rule changes (e.g. adding a terminal status other than `closed` — watch hardcodes `TERMINAL_STATUSES = ['closed']` in `core.ts`, although `approved` is also a done-class status, while TUI uses `board.counts` from its own rules).
- Fix approach: Move blocked/ready/counts computation into one shared pure module (e.g. `packages/application` or `packages/surface/src/board.ts`) consumed by both.

**Duplicated workspace discovery:**
- Issue: Upward `.tasks/` discovery with git-worktree fallback exists in both `packages/cli/src/tk.ts` (`rootFrom`) and `packages/surface/src/discover.ts` (`rootFrom`).
- Files: `packages/cli/src/tk.ts`, `packages/surface/src/discover.ts`
- Impact: If worktree discovery semantics change in one place, the CLI and TUI/web disagree about which workspace is active.
- Fix approach: Have the CLI import `discover` from `@tasks/surface` and delete `rootFrom`.

**Two test runners:**
- Issue: CI and the root `test` script run everything on `bun test`, but `vitest.config.ts` and the `vitest` devDependency remain, and the `test` scripts of `@tasks/file`, `@tasks/postgres` (and `@tasks/review`'s `test:integration`) still invoke `vitest run`.
- Files: `vitest.config.ts`, `package.json`, `packages/{file,postgres,review}/package.json`
- Impact: Two runners advertised; contributors may run vitest against bun-only tests (`bun:test` imports, OpenTUI test-utils) and get confusing failures.
- Fix approach: Move the remaining package scripts to `bun test`, then delete `vitest.config.ts` and the vitest devDependency (test files may keep importing the `vitest` API, which `bun test` resolves).

**`tk finish` missing from `tk help`:**
- Issue: `tk finish` — the only path into `ready-to-review` — has no line in the main help text (it appears only in the `TK_SESSION` env note), and `tk agent`, `tk runs`/`run`, `tk lease`, `tk sprint`, `tk archive` are also absent; `tk daemon`'s help still says "per-workspace daemon" although `tkd` is one per user.
- Files: `packages/cli/src/tk.ts` (help text)
- Fix approach: Add the missing lines next to `work` / `review`; `tk finish --help` currently falls back to the full help.

**Unbounded event log:**
- Issue: `.tasks/events.jsonl` is append-only with no retention or trimming, and cursors are keyed by host for a future multi-host merge that does not exist yet.
- Files: `packages/surface/src/events/log.ts`, `packages/surface/src/events/cursors.ts`
- Impact: The log grows forever; `--drain` for a fresh subscriber and `GET /api/events?after=0` page through the whole history.
- Fix approach: Rotation with a persisted base seq, keeping per-subscriber cursors valid.

## Known Bugs

No `TODO`/`FIXME`/`HACK`/`XXX` markers exist in `packages/` (verified by grep), and no reproducible bug was found during this scan. The stale-lock behavior under Fragile Areas is the closest latent-bug candidate.

## Security Considerations

**`tk web` has an unauthenticated API (loopback-only by default, tasks-fug7; browser-borne attacks closed, tasks-htre):**
- Risk: the JSON API has no authentication, so whoever can connect and send their own headers can read and mutate the tracker, stop the server, write files in a task worktree (`PUT /api/review/:id/file`) and commit there. Until tasks-fug7 the server listened on every interface, so that included any LAN peer running `curl -H 'Host: localhost:<port>' http://<machine>:<port>/…` — the request guard checks the `Host` header, which the peer chooses.
- Files: `packages/web/src/server.ts` (serve setup), `packages/web/src/guard.ts`, `packages/surface/src/runtime.ts` (`resolveWebHost`, `webUrl`, `webBindWarning`)
- Current mitigation: `Bun.serve` is given `hostname: 127.0.0.1` unless the user asks otherwise, so nothing off the machine can open a connection (verified: a connect to the LAN address is refused). `--host <addr>` / `TK_WEB_HOST` / config `webHost` opt in to another bind; that prints a one-line warning, and the guard's Host allowlist grows by that address only (a wildcard bind adds the machine's own interface addresses). The daemon-hosted server takes the same host through `web.start`. `guardRequest` still runs before every route and closes the paths that go through the user's browser: a `Host` outside the allowlist is refused on every request (DNS rebinding), and anything but `GET`/`HEAD` needs `content-type: application/json` plus, when the browser sends them, a same-origin `Sec-Fetch-Site` and `Origin`. Rules and reasoning: Architecture → Request guard.
- What remains: any local process (another user on a shared machine included) can still reach the loopback port, and with a non-loopback `--host` every peer that can reach the address has full access — the warning says so, nothing enforces it. A server started by a tk older than tasks-fug7 keeps its all-interfaces bind until it is restarted; `tk web` says so when it repoints one (`… is bound to every interface (started by an older tk) … run tk web stop, then tk web`). IPv6 loopback (`[::1]`) is no longer served by default; `localhost` URLs rely on the client falling back to `127.0.0.1`, which browsers, curl and Bun's `fetch` do.
- Recommendations: a per-instance token would be needed to stop other local processes, and is the precondition for making LAN sharing safe.

**Blob responses served with stored mime (hardened, tasks-dqir):**
- Risk: Blob bytes are served back with the stored `mime` from metadata. Without hardening, a stored `image/svg+xml` or `text/html` blob navigated directly executes script in the board's origin.
- Files: `packages/web/src/server.ts` (blob endpoint, `BLOB_SECURITY_HEADERS`)
- Current mitigation: the blob route sends `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` and `X-Content-Type-Options: nosniff`, so a directly opened blob runs no script and has an opaque origin; the UI renders image evidence (SVG included) only through `<img>`, and HTML interpolation escapes via `esc()`. Covered by `packages/web/test/taskview.test.ts`.
- Recommendations: Consider `Content-Disposition: attachment` for non-image mimes.

**Positive notes (do not regress):**
- Hook installers refuse to follow symlinks and check managed content before rewriting (`packages/cli/src/hooks.ts:351+`).
- Self-update verifies `checksums.txt` SHA-256 before atomically replacing the binary (`packages/cli/src/update.ts`, `installDownloadedBinary`).
- SQL adapters are fully parameterized (`$1`/`?` bindings; the only `${}` interpolation is over trusted clause fragments at `postgres/src/index.ts:56`).

## Performance Bottlenecks

**Full-board reload per event burst:**
- Problem: Change detection is now cheap (readers tail `.tasks/events.jsonl`), but reacting is not: the TUI reloads the whole board (`loadBoard()` → `surface.all()`) once per 100 ms event burst, and `runWatchLoop` lists the entire issue page (`limit: 100_000`) on every tick that delivers events, to attach board `counts`.
- Files: `packages/tui/src/store.ts`, `packages/surface/src/watch/core.ts`
- Cause: Counts and the board model are recomputed from a full page; the file backend re-reads and JSON-parses every issue file on each `list()`.
- Improvement path: Apply the event's `task` id incrementally (re-read one issue), or compute counts lazily only for subscribers that read them.

**O(N²) blocked computation in watch diff:**
- Problem: `boardCounts` builds `blockedIds` with `all.some(...)` nested inside `all.filter(...)` per issue (`packages/surface/src/watch/core.ts`), re-scanning the full page for each issue on every delivering tick (the CLI's `tk stats` repeats the same pattern).
- Files: `packages/surface/src/watch/core.ts`
- Cause: Naive dependency resolution; fine at hundreds of issues, quadratic at tens of thousands.
- Improvement path: Build a `Map<targetId, boolean(open)>` of blockers once per tick, then one pass over dependency edges (same pattern as `isBlocked` in `packages/tui/src/store.ts`).

**History append not batched:**
- Problem: `#appendHistory` opens/appends per event with `fs.appendFileSync`, and `#readHistory` parses the entire NDJSON file to produce `AuditEntry[]` with synthesized sequential ids (`packages/file/src/index.ts:236-260`).
- Files: `packages/file/src/index.ts`
- Cause: Append-only design without compaction or indexing.
- Improvement path: Acceptable at current scale; if audit trails grow, add rotation or an index file (last line offset).

## Fragile Areas

**File adapter lock has no liveness check:**
- Files: `packages/file/src/index.ts:266-294` (`#acquireLock`/`#releaseLock`)
- Why fragile: `mkdir`-based lock with a 5s timeout, after which the lock is force-released **without checking the PID file it just wrote** — two concurrent processes can end up both believing they hold the lock (holder paused, NFS, or simply >5s transaction). The wait loop busy-spins for 10ms instead of sleeping.
- Safe modification: Before force-release, read `<lock>/pid` and `kill(pid, 0)` to confirm the holder is dead; replace the busy-wait with `Bun.sleepSync(10)`.
- Test coverage: `packages/file/test/file.test.ts` covers happy paths; no concurrent-process lock contention test.

**TUI event tail swallows consumer errors:**
- Files: `packages/tui/src/store.ts` (`TuiStore.watch` → `tailEvents`; "a consumer error must not kill the tail")
- Why fragile: An exception while handling a log line is dropped silently; only a failed `loadBoard()` refresh surfaces (stale flag + toast).
- Safe modification: Count consecutive handler failures and surface them in the status bar.
- Test coverage: `packages/tui/test/events.test.ts` covers toast mapping; the tail-and-reload loop is exercised only through render tests.

**SQLite adapter serializes everything through one shared connection:**
- Files: `packages/sqlite/src/index.ts:55-56` (`withinTransaction` promise chain; comment: "concurrent transactions would nest BEGIN on it and wedge the handle")
- Why fragile: Any code path that mutates via the raw `#db()` outside `withinTransaction` breaks the serialization invariant.
- Safe modification: Keep all writes routed through `transact`; add an assertion/comment contract on the private handle.

**Recursive Tarjan cycle detection:**
- Files: `packages/tui/src/store.ts` (`detectCycles`, `strongConnect` recursion)
- Why fragile: Deep dependency chains (thousands deep) overflow the JS stack; code comment itself says it is sized for "board sizes here are TUI-scale."
- Safe modification: If boards ever get big, convert to an explicit-stack iterative Tarjan.

**Test artifacts committed into the repo:**
- Files: `.agents/tests/tui-test-*/` (PNG/GIF screenshots, currently dirty in the worktree)
- Why fragile: Binary verification artifacts churn with every TUI change and bloat diffs.
- Safe modification: Move screenshots out of git or gitignore the directories.

## Scaling Limits

**Board reloads are O(total issues):**
- Current capacity: Comfortable to low thousands of issues (file backend: per-file reads on each reload; watch counts cap at `limit: 100_000`).
- Limit: Bursty writers (many agents) trigger a full reload per burst in every open TUI and watcher; the 100k cap silently truncates counts beyond it.
- Scaling path: Incremental board updates keyed by the event's `task`; the event wire already names the touched task and kind.

**SQLite single-connection throughput:**
- Current capacity: One writer at a time (promise-chain serialization).
- Limit: Write-heavy agent workloads queue on the chain; fine locally, a ceiling for concurrent automation.
- Scaling path: WAL mode + write coalescing, or direct agents at the postgres backend.

## Dependencies at Risk

**Hard Bun coupling:**
- Risk: `Bun.S3Client` (`packages/s3/src/index.ts`), `Bun.serve` (`packages/web/src/server.ts`), `bun:sqlite` (`packages/sqlite/src`), `Bun.spawnSync`, `Bun.SHA256`, and the compiled `/$bunfs/` check (`packages/cli/src/update.ts`) — the codebase cannot run on Node, and Bun minor bumps have historically changed `Bun.serve`/`S3Client` behavior.
- Impact: Runtime upgrades are load-bearing migrations; CI must pin `packageManager: bun@1.3.14` (`package.json`).
- Migration plan: None needed by choice; keep `bun.lock` in lockstep and smoke-test `tk web`, `tk watch`, and `tk update` on every Bun bump.

**Dual validation libraries:**
- Risk: `zod@^4` (domain schemas) and `typebox@^1.3.18` (pi-extention tool schemas only, `packages/pi-extention/src/index.ts:15`) coexist as root dependencies.
- Impact: Two schema ecosystems to track for CVEs/breaking changes; typebox exists only because omp maps it for extension tool schemas (`pi-extention/src/index.ts:6-8`).
- Migration plan: Keep the split intentional and documented; do not add a third.

## Missing Critical Features

**Dolt sync described but not implemented:**
- Problem: `AGENTS.md` states issues live in a local Dolt database and sync via `refs/dolt/data` on the git remote; this codebase contains no Dolt sync — the only Dolt code is the beads migration reader (`packages/beads/src/workspace.ts`), and `.tasks/` has no `issues.jsonl` passive export.
- Blocks: Multi-machine sync for the file backend; the documented sync story is aspirational.
- Fix approach: Either implement `refs/dolt/data` push/pull or correct `AGENTS.md` to describe the actual storage adapters (`file`/`sqlite`/`postgres`) and the `.tasks/` runtime layout.

**No automated backup/rotation of `.tasks/`:**
- Problem: `tk backup` produces a one-shot archive (`formatBackup` in `packages/cli/src/presentation.ts`); there is no scheduled or post-write snapshot, and the sqlite backend is a single `tasks.db` file.
- Blocks: Recovery from corruption without external tooling.
- Fix approach: Add a `tk backup --cron`-style hook or document a standard sqlite `.backup` recipe per backend.

## Test Coverage Gaps

**`@tasks/s3` — zero tests:**
- What's not tested: Everything — `S3BlobStore` put/read/meta/delete, AWS profile credential resolution, key construction (`packages/s3/src/index.ts`, no test file in `packages/s3/test/`).
- Files: `packages/s3/src/index.ts`
- Risk: Blob attachments silently break (or corrupt sidecar/data pairs) with no signal until used in production.
- Priority: High

**pi-extention — tool contracts thinly tested:**
- What's not tested: The inbox is covered (`inbox.test.ts`, ~340 lines), but tool registration contracts (`index.ts`, ~520 lines) and `WatchManager` lifecycle and daemon fallback (`watch-manager.ts`, ~320 lines) only through `entry.test.ts` (~90 lines).
- Files: `packages/pi-extention/src/index.ts`, `packages/pi-extention/src/watch-manager.ts`, `packages/pi-extention/test/entry.test.ts`
- Risk: Watchers outliving their session; tool schema drift against omp.
- Priority: High

**Web server and client shell:**
- What's not tested: the ~1,830-line inline SPA in `packages/web/src/app.html` has no browser tests (board, modal and task-view interactions are verified manually); the server side is covered by `server`, `taskview`, `review`, `live`, `events` and `edit-loop` suites.
- Files: `packages/web/src/app.html`, `packages/web/src/server.ts`, `packages/web/test/server.test.ts`
- Risk: Regressions in the browser UI ship unnoticed (only mitigated by manual screenshots under `.agents/tests/`).
- Priority: High

**TUI store logic:**
- What's not tested: `packages/tui/src/store.ts` (~440 lines) — board derivation and `detectCycles` — has no `store.test.ts`; the render tests exercise it only through views.
- Files: `packages/tui/src/store.ts`, `packages/tui/test/`
- Risk: Counter/blocking drift (see duplicated-logic debt) lands without test failure.
- Priority: Medium

**Domain and application cores are thinly direct-tested:**
- What's not tested: `packages/domain/test/issue.test.ts` is 30 lines and `packages/application/test/ports.test.ts` is 12 for the core entity schemas, wire codecs and run side effects (the review-record, stat-card and PR-record helpers have their own suites). Both are exercised transitively via adapter tests.
- Files: `packages/domain/test/issue.test.ts`, `packages/application/test/ports.test.ts`
- Risk: Wire-format round-trip regressions surface as confusing adapter failures instead of domain failures.
- Priority: Medium

---

*Concerns audit: 2026-11-12*
