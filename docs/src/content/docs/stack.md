---
title: "Stack"
order: 4
---
# Technology Stack

**Analysis Date:** 2026-11-12

## Languages

**Primary:**
- TypeScript 5.9.3 — source of 18 of the 19 packages in `packages/*`; compiled per-package with `tsc -p tsconfig.json` to `dist/`. TSX in the TUI (`packages/tui/src/app/*.tsx`), the vendored review component (`packages/review`) and the web review island (`packages/web/src/client/review-island.tsx`, bundled by Bun for the browser).
- Luau — `packages/lua` (hand-written tk RPC client, tested with lune).
- POSIX Shell — `install.sh` (release installer).

**Secondary:**
- None.

## Runtime

**Environment:**
- Bun 1.3.14 (pinned via `packageManager` in `package.json`; CI installs 1.3.14). README requires Bun 1.3+ to run from source.
- Packages run directly from TypeScript under Bun (`bun` export conditions in every package `package.json` map to `./src/index.ts`); node compatibility is maintained only where needed — `packages/sqlite/src/index.ts` falls back from `bun:sqlite` to `node:sqlite` (`DatabaseSync`) when loaded under Node (pi host via jiti).
- `bun-types` ^1.4.0 supplies global types (`"types": ["bun-types"]` in root `tsconfig.json`).

**Package Manager:**
- Bun workspaces (root `package.json` declares `"workspaces": ["packages/*"]`).
- Lockfile: `bun.lock` present (CI installs with `--frozen-lockfile`).

## Frameworks

**Core:**
- OpenTUI 0.5.11 (`@opentui/core`, `@opentui/react`) — terminal UI framework for `packages/tui`; renderer, `useKeyboard`, `NativeImage`, `TextareaRenderable` all come from OpenTUI.
- React ^19.2.0 — component model inside the OpenTUI TUI (`createRoot`, hooks; `packages/tui/src/app/App.tsx`) and the review component; `react-dom` 19.2.8 for the web review island.
- `@pierre/diffs` 1.3.5 — diff and file rendering (and the inline editor) for the web review views and the vendored review component.
- New web app (`packages/web-app`, W1–W5): Vite 8.3.8, React 19.2.8 + `react-dom`, TanStack Router 1.170.46 (code-based routes) and TanStack Query 5.107.1, Zustand 5.1.0, Tailwind CSS 4.3.5 (`@tailwindcss/vite`, `tw-animate-css`) with shadcn/ui (new-york; Radix `react-slot` and `react-dialog` 1.1.15 (the diff modal and image viewer), `@pierre/diffs` 1.3.5 for the review screens, `class-variance-authority` 0.7.1, `clsx`, `tailwind-merge` 3.7.0, `lucide-react` 1.73.0). Dev tools: Vitest 5.1.0 with jsdom 31.0.1 and Testing Library, Playwright 1.65.1, TypeScript 5.9.3. All pinned exactly; bun is the package manager. `bun run build` builds it into `packages/web-app/dist`; `bun run --filter @tasks/web-app embed` then bundles the legacy review island (`bun build --target=browser`) and generates `packages/web/src/app-assets.ts`, which imports the new app's files, `app.html` and the island with `with { type: "file" }` so `bun build --compile` carries them (the generated file is never committed); the root `bunfig.toml` keeps `bun test` out of the package (Vitest owns it).
- No HTTP framework — `packages/web/src/server.ts` uses Bun's native HTTP server (`Bun.serve` in tests, `Response`-based handlers).
- No web framework on the CLI — hand-rolled arg parsing in `packages/cli/src/args.ts`.

**Testing:**
- `bun test` — the main runner: the root `test` script and CI (`bun test packages/*/test/*.test.ts`) run every suite with it, and OpenTUI test-utils require it (`@opentui/react/test-utils` in `packages/tui/test/app.test.tsx`). Most suites import their API from `'vitest'`, which `bun test` resolves.
- vitest ^4.0.16 — still the runner in the `test` scripts of `@tasks/file`, `@tasks/postgres` and `@tasks/review`'s `test:integration`. Match the package's `test` script.

**Build/Dev:**
- `tsc` (TypeScript ^5.9.3) — per-package ESM build to `dist/` with `.d.ts` + source maps; packages build their workspace deps first via chained `bun run --filter` calls.
- `bun build --compile` — single-file executables for 4 targets (linux-x64, linux-arm64, darwin-x64, darwin-arm64), defined in `.github/workflows/build-binaries.yml`. Data files the binary needs at runtime must be imported, not read from a path next to the source: `packages/cli/src/assets.ts` imports `SKILL.md` and `tk-section.md` `with { type: "text" }`, so the bundler inlines them (`packages/cli/src/text-assets.d.ts` types `*.md` modules).

## Key Dependencies

**Critical:**
- `zod` ^4.2.1 — all domain modeling and wire validation. Branded schemas (`packages/domain/src/issue.ts`: `IssueIdSchema` with `z.string().brand<'IssueId'>()`), `.strict()` config schemas (`packages/workspace/src/config.ts`), plus bd wire-format converters. Used by domain, workspace, root; changing domain shapes means touching zod schemas.
- `pg` ^8.16.3 — PostgreSQL adapter (`packages/postgres/src/index.ts`: `Pool`, `PoolClient`; `packages/postgres/src/blob.ts` for blob storage).
- `typebox` ^1.3.18 — LLM tool input schemas in the agent extension (`packages/pi-extention/src/index.ts`).
- `@modelcontextprotocol/server` ^2.4.0 — MCP server SDK in `packages/daemon` only (`src/mcp.ts`): `McpServer`, `serveStdio` over a socket transport, `fromJsonSchema`. Serves 2026-07-28 and legacy `initialize` clients.
- `@opentui/core` / `@opentui/react` 0.5.11 — the entire TUI rendering layer; version-locked pair.

**Infrastructure:**
- `@tasks/*` workspace packages — hexagonal layering: `domain` → `application` (ports/use-cases) → adapters (`sqlite`, `postgres`, `file`, `s3`) → `workspace` (config/storage composition) → `surface` (typed API + event log + watch, over `git`) → `rpc`/`daemon` → `cli`/`tui`/`web`/`pi-extention`; `review` is the diff/review component used by `tui` and `web`.
- `ws` ^8.18.0 — declared in `packages/tui` devDependencies; no import found in `packages/tui` source (likely vestigial).
- `@types/node` ^22, `@types/react` ^19.2.0, `@types/pg` — type-only.

## Configuration

**Environment:**
- Workspace config lives in `.tasks/config.json` (per-project), validated by zod in `packages/workspace/src/config.ts`. Keys: `prefix`, `storage` (`{backend: file|sqlite|postgres, filename?, url?, urlEnv?}`), `attachments` (`{store: fs|s3|postgres, s3?, postgres?, lfs?}`), `webPort`, `webHost` (tk web bind address, default `127.0.0.1`), `worktree` (`{dir?, post_start?, post_checkout?, pre_end?, install?}` — see [Task worktrees](#task-worktrees)), `tuiImage` (`{width, height}`).
- Env vars: `TASKS_DATABASE_URL` (postgres connection string, env-indirected on purpose so credentials never land in committed config — `packages/workspace/src/storage.ts`), `TK_WEB_PORT` (web server port override, `packages/web/src/main.ts`), `TK_RUNTIME_DIR` (tkd socket directory, `packages/daemon/src/socket.ts`), `TK_WEB_HOST` (web server bind address override), `TK_BUILD_REF` (compile-time `--define` baked by CI, `.github/workflows/build-binaries.yml`); the task → review loop adds optional `TK_SESSION`, `TK_HARNESS`, `TK_GH`, `TK_INBOX`, `TK_EVENTS` (see [Integrations](#environment-configuration)).
- No `.env` files present in the repo (checked; none exist). No `bunfig.toml`. No inline secrets.
- `skills-lock.json` — lockfile for agent skills pulled from GitHub/local sources (hashes recorded).
- Root `package.json` `pi` and `omp` fields register the agent extension entry (`./packages/pi-extention/src/index.ts`) and skill globs for both agent hosts.

**Build:**
- `tsconfig.json` (root, extended by every package) — strictest settings: `strict`, `exactOptionalPropertyTypes`, `noPropertyAccessFromIndexSignature`, `verbatimModuleSyntax`, `isolatedModules`, `composite`, `declaration`+`declarationMap`, `forceConsistentCasingInFileNames`, `types: ["bun-types"]`.
- CI npm registry goes through a proxy (`fbr.land`) with an 8-attempt retry loop in `.github/workflows/build-binaries.yml` (burst rate-limiting).

## Platform Requirements

**Development:**
- Bun 1.3+; macOS or Linux; `git` (worktrees, changesets); `gh` only for `tk pr`. TUI pty E2E (`packages/tui/test/smoke.ts`) additionally needs `tmux` (OpenTUI's Zig renderer stalls on a bare pty). AWS CLI only needed to test S3 profile credential lookup.

**Production:**
- Self-contained single-binary `tk` (no Bun required at runtime) for linux/darwin on arm64/x64, published as GitHub Release assets with `checksums.txt` (sha256). Consumers install via `install.sh` (curl/wget + shasum) or Homebrew (`nsxbet/tap/tasks`); `tk update` (in `packages/cli/src/update.ts`) self-updates from GitHub Releases or shells out to `brew upgrade`.
- Optional: an SVG rasterizer for SVG evidence in `tk show` and the TUI — `rsvg-convert` (librsvg: `brew install librsvg`, `apt-get install -y librsvg2-bin`), or `sips`, which ships with macOS. It is spawned as a system tool (`packages/terminal-image/src/svg.ts`), not bundled; without one, SVG evidence shows its name and a hint instead of an image. The web review needs none.
- The web UI (`tk web`) runs wherever Bun runs; it binds a port on loopback (defaults `WEB_DEFAULT_PORT` and `WEB_DEFAULT_HOST` in `packages/surface/src/runtime.ts`) and coordinates single-instance/port-busy behavior through a runtime registry on disk (`packages/surface/src/runtime.ts`).

---

*Stack analysis: 2026-11-12*
