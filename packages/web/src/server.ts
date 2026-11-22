/**
 * tk web — local web UI over a tasks workspace, the browser sibling of the TUI.
 * One Bun HTTP server serves the single-page shell (app.html) plus a small
 * JSON API over the same typed surface the CLI and TUI use. Dev mode (`--dev`)
 * adds an SSE channel that live-reloads the page when the shell file changes
 * and opens the browser automatically.
 *
 * Instance model: one shared interface. The first server binds the default
 * port; a later `tk web` from any workspace repoints that live instance at
 * its own workspace via POST /api/open instead of starting a rival server,
 * so exactly one web UI exists to keep open in a browser tab.
 */
import { watch as nativeWatch, type FSWatcher } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { reviewOps, reviewThreads, worktreeOf, type ReviewIssueLike, type ReviewOpOutcome } from "./review.js";
import { ReviewCommentStoreError } from "@tasks/review";
import { gitBranchHead, gitCommonDir } from "@tasks/git";
import { REVIEW_PARAM, WORKSPACE_PARAM } from "@tasks/domain";
import {
  createSurface, parseQualifiedId, pidAlive, QualifiedIdError, resolveWorkspaceKey, probeWebServer, readRuntimeRegistry, readWebWorkspaces, recordWorkspace, rootFrom, workspaceKey,
  isLoopbackHost, isWildcardHost, registerRuntime, unregisterRuntime, WEB_DEFAULT_HOST, WEB_DEFAULT_PORT, WEB_RUNTIME_ID, webProbeUrl, webUrl, writeWebWorkspaces,
  type SurfaceError, type TasksSurface, type WebRuntimeRow, type WebServerStatus,
} from "@tasks/surface";
import { guardRequest, hostAllowlist } from "./guard.js";
import { embeddedApp, embeddedLegacy } from "./app-assets.js";
import { dispatchRpc, rpcResponse, PROTOCOL_VERSION, type RpcOutcome, type RpcRequest, type SurfaceLease } from "@tasks/rpc";
import { lastEventSeq, listWorkspaces, mergedTail, normalizeKinds, readEvents, tailEvents, toWatchEvent, type MergedTailHandle, type TailHandle, type WatchEvent } from "@tasks/surface";

/** Per-connection data of a `/ws` socket (none yet; the connection is the subscription). */
export type WsData = Record<string, never>;

export interface WebServerOptions {
  readonly root: string;
  /** Port to bind; 0 binds an ephemeral port (tests). Omitted: the shared default. */
  readonly port?: number;
  /**
   * Address to bind (already normalized — see `resolveWebHost`). Omitted: `127.0.0.1`,
   * so only this machine can connect. Any other value also extends the request
   * guard's Host allowlist to that address.
   */
  readonly host?: string;
  readonly dev?: boolean;
  /** Directory of the built new app. Omitted: the embedded files, else `packages/web-app/dist`. `null`: no new app (`/` serves the legacy page) — tests. */
  readonly appDist?: string | null;
  /** Inject an existing surface (daemon hosting): reused verbatim, never closed by the server. */
  readonly surface?: TasksSurface;
  /** Invoked whenever the server tears itself down (HTTP /api/stop or failed ownership probe), so a host can drop its reference. */
  readonly onStopped?: () => void;
}

export interface WebServer {
  readonly port: number;
  /** The bound address. */
  readonly host: string;
  readonly url: string;
  readonly status: () => WebServerStatus;
  /** Repoints the server at another tasks workspace (`POST /api/open`). */
  readonly open: (path: unknown) => Promise<{ ok: boolean; message?: string }>;
  readonly close: () => Promise<void>;
}

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

const shellPath = (): string => join(import.meta.dir, "app.html");

/** Most events one GET /api/events page returns; page on with `after=<last seq>`. */
export const EVENTS_PAGE_LIMIT = 512;

/**
 * The review island ships as a single browser bundle built from its React
 * entrypoint. The bundle is cached outside dev; dev rebuilds per request so
 * edits show up with the shell's own reload workflow.
 */
let islandBundle: string | null = null;
const islandBundleFor = async (dev: boolean): Promise<string | null> => {
  // A release binary carries the prebuilt bundle (Bun.build cannot see the sources there).
  if (embeddedLegacy.reviewIsland !== null) return Bun.file(String(embeddedLegacy.reviewIsland)).text();
  if (!dev && islandBundle !== null) return islandBundle;
  try {
    const build = await Bun.build({
      entrypoints: [join(import.meta.dir, "client", "review-island.tsx")],
      target: "browser",
      minify: !dev,
    });
    if (!build.success) {
      for (const message of build.logs) console.error(message);
      return null;
    }
    islandBundle = await build.outputs[0]!.text();
    return islandBundle;
  } catch (cause) {
    console.error(`review island build failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    return null;
  }
};

/**
 * Thrown when the requested port is taken. Carries the running tk web server's
 * identity when one answered the probe, so the CLI can tell the user exactly
 * what to stop or how to dodge the port.
 */
export class PortBusyError extends Error {
  readonly port: number;
  readonly live: WebServerStatus | null;
  constructor(port: number, live: WebServerStatus | null) {
    super(
      live === null
        ? `port ${port} is in use by another process — pick --port N`
        : `port ${port} already serving ${live.workspace} — run tk web to repoint the shared instance here, stop it with tk web stop, or pick --port N`,
    );
    this.name = "PortBusyError";
    this.port = port;
    this.live = live;
  }
}

/**
 * Evidence blobs are agent-written bytes served from the app's own origin, and
 * an SVG (or HTML) blob is an active document when its URL is opened directly.
 * The UI only ever shows them through `<img>` (where browsers never run SVG
 * script); these headers close the direct-navigation hole: `sandbox` gives the
 * document an opaque origin with scripts disabled, `default-src 'none'` blocks
 * every subresource and script (inline styles stay, SVG mocks need them), and
 * `nosniff` stops the stored mime from being second-guessed.
 */
export const BLOB_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "x-content-type-options": "nosniff",
};

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** A same-origin redirect that is never cached (the target depends on server state). */
const seeOther = (location: string): Response =>
  new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });

/**
 * The small standalone page `?ws=` links answer with when they cannot go
 * straight to the shell: never framed (clickjacking the confirm button), never cached.
 */
const workspacePage = (status: number, body: string): Response =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>tk web · workspace</title>`
      + `<meta name="viewport" content="width=device-width, initial-scale=1">`
      + `<style>body{font:15px/1.5 ui-sans-serif,system-ui,sans-serif;max-width:46rem;margin:12vh auto;padding:0 1.5rem;color:#1d1d1f;background:#fafafa}`
      + `@media (prefers-color-scheme:dark){body{color:#e8e8ea;background:#16161a}code{background:#26262c!important}}`
      + `h1{font-size:1.25rem;margin:0 0 .75rem}code{font:13px ui-monospace,monospace;background:#ececf0;padding:.1rem .35rem;border-radius:4px;word-break:break-all}`
      + `.actions{margin-top:1.5rem;display:flex;gap:.75rem;align-items:center}button{font:inherit;padding:.4rem .9rem;border-radius:6px;border:1px solid #6b6bf5;background:#6b6bf5;color:#fff;cursor:pointer}`
      + `a{color:#6b6bf5}.err{color:#d9534f}</style></head><body>${body}</body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-frame-options": "DENY",
        "content-security-policy": "frame-ancestors 'none'",
      },
    },
  );

const rejectedWorkspaceBody = (wanted: string, reason: string, active: string): string =>
  `<h1>Not a tasks workspace</h1>`
  + `<p>This link asked tk web to open <code>${escapeHtml(wanted)}</code>, but that folder is not a tasks workspace, so nothing was switched.</p>`
  + `<p class="err">${escapeHtml(reason)}</p>`
  + `<p>Still serving <code>${escapeHtml(active)}</code>. Run <code>tk init</code> in the folder to make it a workspace, or <code>tk web</code> from inside one.</p>`
  + `<div class="actions"><a href="/">Open the board for ${escapeHtml(active)}</a></div>`;

const confirmWorkspaceBody = (root: string, active: string, location: string): string =>
  `<h1>Switch tk web to another workspace?</h1>`
  + `<p>This link wants to open <code>${escapeHtml(root)}</code>.</p>`
  + `<p>tk web is serving <code>${escapeHtml(active)}</code>. Switching moves every open tk web tab to the new workspace.</p>`
  + `<p>You are seeing this page because the link did not come from you directly (another site, or a browser that does not say where a navigation came from).</p>`
  + `<div class="actions"><button id="go" type="button">Switch workspace</button><a href="${escapeHtml(location)}">Stay on ${escapeHtml(active)}</a></div>`
  + `<p class="err" id="err"></p>`
  + `<script>document.getElementById("go").addEventListener("click",async()=>{`
  + `try{const r=await fetch("/api/open",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({path:${JSON.stringify(root).replace(/</g, "\\u003c")}})});`
  + `if(!r.ok){const b=await r.json().catch(()=>({}));throw new Error(b?.error?.message||("HTTP "+r.status));}`
  + `location.replace(${JSON.stringify(location).replace(/</g, "\\u003c")});}`
  + `catch(e){document.getElementById("err").textContent="Could not switch: "+e.message;}});</script>`;

/** Every address assigned to an interface of this machine (IPv6 without its zone id). */
const localAddresses = (): ReadonlySet<string> =>
  new Set(Object.values(networkInterfaces()).flatMap((list) => list ?? []).map((entry) => entry.address.split("%", 1)[0]!.toLowerCase()));

/**
 * THE redirect table for page URLs that existed before the new app (W15), in one place.
 * `key` is the workspace key the link names (`?ws=`, `<key>:<id>`) or, for a link without one, the
 * served workspace's own key; null only for a bare `/`. `built` says whether the new app is served.
 *
 * Built (tasks-rmvi, Review move D): `/tasks/<id>[/diff|/file]` go to `/p/<key>/tasks/<id>[/diff|/file]`
 * and `/review` to `/p/<key>/review`; tasks-9xvs: `/list`, `/board`, `/graph` and `/insights` go to `/p/<key>/list|board|graph|insights`; `/` goes to `/p/<key>` when the link named a workspace. The query
 * (`review=`, `file=`, `path=`, `evidence=`, `tab=`) rides along; `ws` is settled by the caller and
 * already stripped. Unbuilt: every one of these falls back to the same path under `/legacy/`.
 * `/legacy/…` itself is never redirected here: the old page keeps working unchanged.
 */
const TASK_PAGE = /^\/tasks\/([^/]+)(\/(?:diff|file))?\/?$/;
export const pageRedirect = (path: string, rest: string, key: string | null, built: boolean): string => {
  if (path === "/") return built ? (key !== null ? `/p/${key}${rest}` : `/${rest}`) : `/legacy/${rest}`;
  if (path.startsWith("/p/") || path === "/inbox") return `${path}${rest}`;
  if (built && key !== null) {
    const task = TASK_PAGE.exec(path);
    if (task !== null) return `/p/${key}/tasks/${task[1]!}${task[2] ?? ""}${rest}`;
    if (/^\/review\/?$/.test(path)) return `/p/${key}/review${rest}`;
    const view = /^\/(list|board|graph|insights)\/?$/.exec(path);
    if (view !== null) return `/p/${key}/${view[1]!}${rest}`;
  }
  return `/legacy${path}${rest}`;
};

/** Request header naming the project (workspace key, `<folder>-<6hex>`) an `/api/rpc` call is for. */
export const PROJECT_HEADER = "x-tk-project";

/** `x-tk-project: *`: the call is for every registered project (rootless dispatch: a fan-out verb returns the envelope). */
export const ALL_PROJECTS = "*";

/** Message pushed down `/ws` for one task event: `{project, seq, type, at, issueId?, counts?, data?}` (`type` is the log line's type). */
export const wsEventFrame = (project: string, event: WatchEvent): string => {
  const { seq, kind, ...rest } = event;
  return JSON.stringify({ project, seq, type: kind, ...rest });
};

/** Message pushed down `/ws` when a task's worktree or branch moved: `{project, type: "review", id, reason}`; same envelope as {@link wsEventFrame}, `type` never collides with a log line type. */
export const wsReviewFrame = (project: string, id: string, reason: "worktree" | "branch"): string => JSON.stringify({ project, type: "review", id, reason });

/** Where the built new app lives when running from source (`bun run --filter @tasks/web-app build`). */
const appDistDir = (): string => join(import.meta.dir, "..", "..", "web-app", "dist");

const contentTypes: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".map": "application/json",
};

/**
 * One file of the built new app: from the embedded map (release binary) first,
 * else from `packages/web-app/dist` (source run). Null when the app is not
 * built, or the path is not one of its files. Never reads outside the dist dir.
 */
export const appFile = async (urlPath: string, dist: string | null = appDistDir()): Promise<Response | null> => {
  if (dist === null) return null;
  const clean = urlPath === "/" ? "/index.html" : urlPath;
  if (clean.includes("\0") || clean.split("/").includes("..")) return null;
  const embedded = dist === appDistDir() ? embeddedApp[clean] : undefined;
  const file = embedded !== undefined ? Bun.file(embedded) : Bun.file(join(dist, clean.split("/").join(sep)));
  if (!(await file.exists())) return null;
  const ext = clean.slice(clean.lastIndexOf("."));
  const hashed = clean.startsWith("/_app/");
  return new Response(file, {
    headers: {
      "content-type": contentTypes[ext] ?? "application/octet-stream",
      "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    },
  });
};

/** Is the new app built (or embedded) in this run? When not, `/` falls back to the legacy page. */
export const appBuilt = async (dist: string | null = appDistDir()): Promise<boolean> => (await appFile("/index.html", dist)) !== null;

export const startWebServer = async (options: WebServerOptions): Promise<WebServer> => {
  // The served workspace is mutable: POST /api/open repoints the whole
  // surface (dispatch root, review threads, worktree watchers) at another
  // tasks workspace, so every request reads the active surface. `owned`
  // marks surfaces this server created itself — only those are closed on
  // switch or shutdown; an injected surface (daemon hosting) stays its
  // owner's responsibility.
  let active: { root: string; surface: TasksSurface; owned: boolean } = {
    root: options.root,
    surface: options.surface ?? await createSurface({ root: options.root }),
    owned: options.surface === undefined,
  };
  const actor = process.env["USER"] ?? "unknown";
  // Server-lifetime lease: one surface per active workspace, closed on switch
  // and in stopServer. Every JSON route is a verb-table skin — dispatch, param
  // validation, and error kinds stay single-sourced in @tasks/rpc; this server
  // only maps outcomes to HTTP.
  const provide = async (): Promise<SurfaceLease> => ({ surface: active.surface, dispose: async () => {} });
  const call = async (method: string, params: Record<string, unknown> = {}): Promise<RpcOutcome> =>
    dispatchRpc({ v: PROTOCOL_VERSION, method, root: active.root, params }, provide, { actor });
  // Project addressing (W10): every /api/rpc call may name its project by key; the
  // key resolves through the machine registry. The active workspace is the
  // fallback for calls without one (the legacy page). Projects other than the
  // active one are opened lazily, kept for the server's life, and tailed so
  // their events reach /ws tagged with their key.
  const activeKey = (): string => workspaceKey(active.root);
  type OpenProject = { root: string; surface: TasksSurface; stop: () => void };
  const extraProjects = new Map<string, OpenProject>();
  const pendingProjects = new Map<string, Promise<{ root: string; surface: TasksSurface } | null>>();
  const watchedKeys = new Set<string>();
  const wsTopic = "tk-events";
  let publishWs: (message: string) => void = () => {};
  const resolveProject = async (rawKey: string): Promise<{ root: string; surface: TasksSurface } | null> => {
    // One resolver for every key spelling (exact or unique prefix): the registry's `resolveWorkspaceKey`.
    let known: { key: string; path: string };
    if (rawKey === activeKey()) return active;
    try { known = await resolveWorkspaceKey(rawKey); } catch (error) { if (error instanceof QualifiedIdError) return null; throw error; }
    const key = known.key;
    if (key === activeKey()) return active;
    const open = extraProjects.get(key);
    if (open !== undefined) return open;
    const pending = pendingProjects.get(key);
    if (pending !== undefined) return pending;
    const task = (async (): Promise<{ root: string; surface: TasksSurface } | null> => {
      const found = await discoverWorkspace(known.path);
      if (!found.ok || workspaceKey(found.root) !== key) return null;
      let surface: TasksSurface;
      try { surface = await createSurface({ root: found.root }); } catch { return null; }
      const dir = surface.store.tasksDir;
      let live = true;
      const after = await lastEventSeq(dir);
      const handle = tailEvents(dir, { after, onEvents: (lines) => { if (live) for (const line of lines) publishWs(wsEventFrame(key, toWatchEvent(line))); } });
      const entry: OpenProject = { root: found.root, surface, stop: () => { live = false; handle.stop(); void surface.store.close().catch(() => {}); } };
      extraProjects.set(key, entry);
      return entry;
    })().finally(() => { pendingProjects.delete(key); });
    pendingProjects.set(key, task);
    return task;
  };
  const errorStatus = (kind: string): number => (kind === "internal" ? 500 : 400);
  // `x-tk-project: *` (the Inbox): rootless dispatch over the registry; each workspace's surface comes from the
  // same per-key cache as a named project, so its events reach /ws through its own tail.
  const allProjects = {
    workspaces: async () => (await listWorkspaces()).map((entry) => ({ key: entry.key, path: entry.path })),
  };
  const provideByRoot = async (root: string): Promise<SurfaceLease> => {
    const project = await resolveProject(workspaceKey(root));
    if (project === null) throw new Error(`not a usable workspace: ${root}`);
    return { surface: project.surface, dispose: async () => {} };
  };
  // The cross-project stream (step 1.4's `mergedTail`, the tail behind the daemon's rootless `events.subscribe`):
  // started with the first /ws socket, it forwards events of every registered project this server has not opened
  // (an opened one is already published by its own tail), so a page hears every project without a `watch`.
  let crossTail: MergedTailHandle | null = null;
  const startCrossTail = (): void => {
    if (crossTail !== null) return;
    crossTail = mergedTail({
      onEvents: (events) => {
        for (const event of events) {
          if (event.project === activeKey() || extraProjects.has(event.project)) continue;
          const { project, path: _path, type: _type, ...rest } = event;
          publishWs(wsEventFrame(project, rest as WatchEvent));
        }
      },
    });
  };
  const threads = (): ReturnType<typeof reviewThreads> => reviewThreads(active.surface.store);
  const issueWire = async (id: string): Promise<ReviewIssueLike | null> => {
    const outcome = await call("issue.show", { id });
    if (!outcome.ok || typeof outcome.value !== "object" || outcome.value === null) return null;
    return outcome.value as ReviewIssueLike;
  };
  const dev = options.dev ?? false;
  const appDist = options.appDist === undefined ? appDistDir() : options.appDist;
  const startedAt = new Date().toISOString();
  // The shared-interface slot is WEB_DEFAULT_PORT; `--port N` moves it, port 0
  // binds an ephemeral port (tests only).
  const port = options.port ?? WEB_DEFAULT_PORT;
  // Loopback unless the caller asked for more: nothing off this machine can
  // connect to the default bind, whatever Host header it sends (tasks-fug7).
  const host = options.host ?? WEB_DEFAULT_HOST;
  const allowedHost = hostAllowlist(host);
  const tasksDir = active.surface.store.tasksDir;
  // Known workspaces for the browser picker: the boot workspace first, then
  // every workspace this server has served (persisted beside the runtime
  // registry so the list outlives the server).
  const workspaces: string[] = [options.root];
  for (const entry of await readWebWorkspaces(tasksDir)) {
    if (!workspaces.includes(entry)) workspaces.push(entry);
  }
  // Crash cleanup: a web row whose pid is gone must not block the next start.
  // Watch rows are untouched — their heartbeat lifecycle belongs to the watcher.
  const staleWebRows = (await readRuntimeRegistry(tasksDir)).filter(
    (row): row is WebRuntimeRow => row.kind === "web" && !pidAlive(row.pid),
  );
  for (const row of staleWebRows) await unregisterRuntime(tasksDir, row.id);
  const live = port === 0 ? null : await probeWebServer(webProbeUrl(host, port));
  if (live !== null) throw new PortBusyError(port, live);

  let shellGeneration = 0;
  let reloadWaiters: Array<((chunk: string) => void) | null> = [];
  const stopWatches: Array<() => void> = [];
  const stopWatching = (): void => { for (const stop of stopWatches) stop(); };
  if (dev) {
    // mtime polling rather than fs.watch: one file, no watcher-type variance across runtimes.
    let lastMtime = 0;
    const ticker = setInterval(() => {
      void (async (): Promise<void> => {
        try {
          const stats = await stat(shellPath());
          if (lastMtime !== 0 && stats.mtimeMs !== lastMtime) shellGeneration += 1;
          lastMtime = stats.mtimeMs;
        } catch { /* shell gone; keep last generation */ }
      })();
    }, 400);
    stopWatches.push(() => clearInterval(ticker));
  }
  // Live review (D-02): a native watcher on each task's worktree and one on
  // the repo's branch refs push a named SSE frame — `event: review` with
  // `{id, reason: "worktree"|"branch"}` — down GET /events; the mounted review
  // island re-fetches its payload instead of the page reloading. The watched
  // set is re-derived from the board every few seconds, so `tk work`-created
  // worktrees join without a server restart. Unnamed `data: reload` frames
  // stay reserved for the dev shell ticker and workspace repoints.
  const watchedWorktrees = new Map<string, { watcher: FSWatcher; ids: Set<string> }>();
  const broadcastReload = (): void => {
    for (const waiter of reloadWaiters) waiter?.(`data: reload\n\n`);
  };
  /** JSON-encoded payload: an id can never inject extra SSE lines. */
  function broadcastReview(id: string, reason: "worktree" | "branch"): void {
    publishWs(wsReviewFrame(activeKey(), id, reason));
    const frame = `event: review\ndata: ${JSON.stringify({ id, reason })}\n\n`;
    for (const waiter of reloadWaiters) waiter?.(frame);
  }
  // Branch-ref watch: one watcher pair per active repo (refs/heads recursive +
  // packed-refs in the common dir). git runs only on a refs event (head
  // re-read) or when a sync pass sees a newly tracked issue — never on a timer.
  let refWatch: { root: string; commonDir: string | null; watchers: FSWatcher[] } | null = null;
  const trackedBranches = new Map<string, string>();
  const lastHead = new Map<string, string | null>();
  const closeRefWatch = (): void => {
    for (const watcher of refWatch?.watchers ?? []) watcher.close();
    refWatch = null;
    trackedBranches.clear();
    lastHead.clear();
  };
  let refDebounce: ReturnType<typeof setTimeout> | undefined;
  const onRefsChanged = (): void => {
    clearTimeout(refDebounce);
    refDebounce = setTimeout(() => {
      refDebounce = undefined;
      void (async (): Promise<void> => {
        const root = active.root;
        for (const [id, branch] of [...trackedBranches]) {
          const head = await gitBranchHead(root, branch);
          if (root !== active.root || trackedBranches.get(id) !== branch) return;
          if (lastHead.get(id) === head) continue;
          lastHead.set(id, head);
          broadcastReview(id, "branch");
        }
      })();
    }, 150);
  };
  const ensureRefWatch = async (): Promise<void> => {
    if (refWatch !== null && refWatch.root === active.root) return;
    closeRefWatch();
    const root = active.root;
    const commonDir = (await gitCommonDir(root))?.trim() || null;
    if (root !== active.root) return;
    const watchers: FSWatcher[] = [];
    if (commonDir !== null) {
      try { watchers.push(nativeWatch(join(commonDir, "refs", "heads"), { recursive: true }, onRefsChanged)); }
      catch { /* no refs/heads yet (fresh repo); packed-refs still covers rewrites */ }
      try {
        watchers.push(nativeWatch(commonDir, (_event, filename) => {
          if (typeof filename === "string" && filename.startsWith("packed-refs")) onRefsChanged();
        }));
      } catch { /* common dir unreadable; branch frames degrade to none */ }
    }
    refWatch = { root, commonDir, watchers };
  };
  const syncWorktreeWatchOnce = async (): Promise<void> => {
    const board = await call("board.get");
    if (!board.ok || typeof board.value !== "object" || board.value === null || !("issues" in board.value)) return;
    const rows = board.value.issues;
    if (!Array.isArray(rows)) return;
    await ensureRefWatch();
    const wanted = new Map<string, Set<string>>();
    const branches = new Map<string, string>();
    for (const row of rows as ReviewIssueLike[]) {
      const worktree = worktreeOf(row);
      if (worktree === null || typeof row.id !== "string") continue;
      const ids = wanted.get(worktree) ?? new Set<string>();
      ids.add(row.id);
      wanted.set(worktree, ids);
      if (typeof row.branch === "string" && row.branch !== "") branches.set(row.id, row.branch);
    }
    for (const [path, entry] of watchedWorktrees) {
      const ids = wanted.get(path);
      if (ids === undefined) {
        watchedWorktrees.delete(path);
        void entry.watcher.close();
      } else {
        entry.ids = ids;
      }
    }
    for (const [path, ids] of wanted) {
      if (watchedWorktrees.has(path)) continue;
      // Native recursive fs.watch, not chokidar: chokidar's per-inode kqueue
      // registration (depth 6 over a worktree with node_modules) corrupts
      // Bun's timer delivery on macOS past a few thousand watched inodes —
      // the event loop stops servicing timers for ~80s and web.start fails
      // its own ownership probe. The native recursive handle stays healthy
      // on the same trees. Top-level build dirs are filtered so installs
      // don't spam frames.
      let debounce: ReturnType<typeof setTimeout> | undefined;
      try {
        const entry: { watcher: FSWatcher; ids: Set<string> } = {
          ids,
          watcher: nativeWatch(path, { recursive: true }, (_event, filename) => {
            const relative = typeof filename === "string" ? filename : null;
            if (relative !== null) {
              const head = relative.split("/", 1)[0];
              if (head === "node_modules" || head === ".git") return;
            }
            clearTimeout(debounce);
            debounce = setTimeout(() => {
              debounce = undefined;
              for (const id of entry.ids) broadcastReview(id, "worktree");
            }, 250);
          }),
        };
        watchedWorktrees.set(path, entry);
      } catch { /* worktree vanished between scan and watch; joins on a later pass */ }
    }
    // Branch heads: drop issues that left the board, seed newly tracked ones.
    for (const id of [...trackedBranches.keys()]) {
      if (branches.get(id) !== trackedBranches.get(id)) { trackedBranches.delete(id); lastHead.delete(id); }
    }
    const root = active.root;
    for (const [id, branch] of branches) {
      if (trackedBranches.has(id)) continue;
      const head = await gitBranchHead(root, branch);
      if (root !== active.root) return;
      trackedBranches.set(id, branch);
      lastHead.set(id, head);
    }
  };
  // Passes are serialized: the 5s ticker and a repoint must not race to open duplicate watchers.
  let syncChain: Promise<void> = Promise.resolve();
  const syncWorktreeWatch = (): Promise<void> => {
    syncChain = syncChain.then(syncWorktreeWatchOnce).catch(() => { /* next pass retries */ });
    return syncChain;
  };
  const worktreeScan = setInterval(() => { void syncWorktreeWatch(); }, 5_000);
  stopWatches.push(() => {
    clearInterval(worktreeScan);
    clearTimeout(refDebounce);
    for (const entry of watchedWorktrees.values()) entry.watcher.close();
    watchedWorktrees.clear();
    closeRefWatch();
  });
  void syncWorktreeWatch();
  // Event wire (D-03): one tail of the active workspace's `.tasks/events.jsonl`
  // pushes every appended line down GET /events as a named SSE frame —
  // `event: task` with the `WatchEvent` JSON — whoever wrote it (CLI, TUI,
  // agents, this server's own RPC). The tail follows `open()` repoints; GET
  // /api/events reads the same log directly.
  /** JSON-encoded payload: user text in an event can never inject extra SSE lines. */
  function broadcastTask(event: WatchEvent, project: string): void {
    publishWs(wsEventFrame(project, event));
    const frame = `event: task\ndata: ${JSON.stringify(event)}\n\n`;
    for (const waiter of reloadWaiters) waiter?.(frame);
  }
  let eventTail: { tasksDir: string; handle: TailHandle } | null = null;
  const stopEventTail = (): void => {
    eventTail?.handle.stop();
    eventTail = null;
  };
  /** (Re)starts the tail on `tasksDir` at its current end; any previous root's tail stops first. */
  const startEventTail = async (dir: string, project: string): Promise<void> => {
    // Pin the start cursor before serving/acking, so a write made right after is never missed.
    const after = await lastEventSeq(dir);
    // Stop after the await: overlapping repoints must never leave two tails running.
    stopEventTail();
    let live = true;
    const handle = tailEvents(dir, {
      after,
      onEvents: (lines) => {
        if (!live) return;
        for (const line of lines) broadcastTask(toWatchEvent(line), project);
      },
    });
    eventTail = { tasksDir: dir, handle: { stop: () => { live = false; handle.stop(); }, done: handle.done } };
  };
  stopWatches.push(stopEventTail);
  await startEventTail(active.surface.store.tasksDir, workspaceKey(options.root));
  void recordWorkspace(options.root);
  // Bind last: a squatted port (any non-tk process) must surface as PortBusyError,
  // not a raw bind crash that leaves the surface store open.
  let server: Bun.Server<WsData>;
  try {
    server = Bun.serve<WsData>({
      port,
      hostname: host,
      websocket: {
        // Pub/sub fan-out: every client hears every opened project's events (frames carry the key);
        // the client picks what it cares about. `{type:"watch", project}` opens a project not served yet.
        open(ws) {
          ws.subscribe(wsTopic);
          startCrossTail();
          ws.send(JSON.stringify({ type: "hello", project: activeKey(), projects: [activeKey(), ...extraProjects.keys()], seq: 0 }));
        },
        async message(ws, raw) {
          let message: unknown;
          try { message = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8")); } catch { return; }
          if (message === null || typeof message !== "object" || (message as { type?: unknown }).type !== "watch") return;
          const key = (message as { project?: unknown }).project;
          if (typeof key !== "string" || key === "") return;
          const project = await resolveProject(key);
          if (project === null) { ws.send(JSON.stringify({ type: "error", project: key, message: "unknown project" })); return; }
          watchedKeys.add(key);
          ws.send(JSON.stringify({ type: "watching", project: key, seq: await lastEventSeq(project.surface.store.tasksDir) }));
        },
        close() {},
      },
      async fetch(request, httpServer): Promise<Response | undefined> {
      // tasks-htre: one guard for every route — a Host that names this server always; same-origin + JSON for anything that changes state.
      const bound = httpServer.port ?? port;
      const refused = guardRequest(request, bound, allowedHost, webUrl(host, bound));
      if (refused !== null) return refused;
      const url = new URL(request.url);
      const body = async (): Promise<Record<string, unknown>> => {
        try {
          const parsed: unknown = await request.json();
          // Guard proves the object shape; individual keys stay unvalidated by design (each read narrows again).
          if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
          return {};
        } catch { return {}; }
      };
      if (request.method === "GET" && url.pathname === "/api/status") {
        return json(status());
      }
      if (request.method === "POST" && url.pathname === "/api/open") {
        const input = await body();
        const result = await open(input["path"]);
        if (!result.ok) return json({ error: { kind: "param", message: result.message ?? "invalid path" } }, 400);
        return json({ ok: true, ...status() });
      }
      if (request.method === "POST" && url.pathname === "/api/stop") {
        // Respond first so the stopper gets a clean ack; the server tears down right after.
        setTimeout(() => { void stopServer(); }, 50);
        return json({ ok: true, stopped: status() });
      }
      if (request.method === "GET" && url.pathname === "/ws") {
        // W11: one WebSocket pushes every opened project's task events, each tagged with its key.
        // A WebSocket handshake is a GET the guard does not origin-check, and unlike a fetch its
        // messages are readable cross-site — so a browser's Origin must be this server's own.
        const origin = request.headers.get("origin");
        if (origin !== null && origin.toLowerCase() !== `http://${(request.headers.get("host") ?? "").toLowerCase()}`) {
          return json({ error: { kind: "forbidden", message: `cross-origin websocket refused (origin: ${origin})` } }, 403);
        }
        if (httpServer.upgrade(request, { data: {} })) return undefined;
        return json({ error: { kind: "invalid_params", message: "/ws needs a WebSocket upgrade" } }, 426);
      }
      // Qualified addresses (tasks-c2g8): `/tasks/<key>:<id>[/diff|file]`, `/p/<key>/tasks/<id>/diff|file` and
      // `review=<key>:<id>,…` name their workspace; settle it like a `?ws=` link and land on the old page under
      // /legacy/ (through `pageRedirect`). (`/p/<key>/tasks/<id>` itself is the new app's route and is not rewritten.)
      const built = await appBuilt(appDist);
      const qualified = request.method === "GET" ? await qualifiedAddress(url, built) : null;
      if (qualified !== null) {
        if ("error" in qualified) return workspacePage(400, rejectedWorkspaceBody(url.pathname, qualified.error, active.root));
        return workspaceLink(request, qualified.url, qualified.root, false, (root, rest) =>
          qualified.url.pathname.startsWith("/legacy/") ? `${qualified.url.pathname}${rest}` : pageRedirect(qualified.url.pathname, rest, workspaceKey(root), built));
      }
      // Page routing (W15). `/legacy/…` is the old hand-written page; `/`, `/p/<key>/…`, `/review` and
      // `/inbox` are the new app; the old un-prefixed page URLs (the links `tk finish` and `tk review` print)
      // redirect into one of the two.
      const isPageRoute = (path: string): boolean =>
        path === "/" || /^\/(?:list|board|graph|insights|review)\/?$/.test(path) || /^\/tasks\/[^/]+(?:\/(?:diff|file))?\/?$/.test(path);
      const legacyPath = url.pathname === "/legacy" ? "/" : url.pathname.startsWith("/legacy/") ? url.pathname.slice("/legacy".length) : null;
      if (request.method === "GET" && url.pathname === "/legacy") return seeOther(`/legacy/${url.search}`);
      const wsParam = url.searchParams.get(WORKSPACE_PARAM);
      const viewPath = legacyPath ?? url.pathname;
      const isLegacyView = legacyPath !== null && isPageRoute(legacyPath);
      const isOldForm = legacyPath === null && url.pathname !== "/" && isPageRoute(url.pathname);
      const isNewApp = legacyPath === null && (url.pathname === "/" || /^\/inbox\/?$/.test(url.pathname) || url.pathname.startsWith("/p/"));
      if (request.method === "GET" && (isLegacyView || isOldForm || isNewApp)) {
        // `?ws=<workspace>` (and the legacy `?path=` on the views — on /tasks/:id/file it is the file) names the
        // workspace the link was printed in: settle it before anything loads so the first data fetch already
        // reads that workspace. Where the link lands: a plain /tasks/:id and `/` go to the new app's
        // `/p/<key>/…`; everything else to the same page under /legacy/.
        const legacy = isPageRoute(viewPath) && /^\/(?:list|board|graph|insights|review)\/?$/.test(viewPath) && url.searchParams.has("path");
        const wanted = wsParam ?? (legacy ? url.searchParams.get("path") : null);
        if (wanted !== null) {
          return workspaceLink(request, url, wanted, legacy, (root, rest) =>
            legacyPath !== null ? `${url.pathname}${rest}` : pageRedirect(viewPath, rest, workspaceKey(root), built));
        }
        if (isOldForm) return seeOther(pageRedirect(url.pathname, url.search, workspaceKey(active.root), built));
        if (isNewApp) {
          if (built) {
            const asset = url.pathname === "/" ? null : await appFile(url.pathname, appDist);
            if (asset !== null) return asset;
            return (await appFile("/index.html", appDist))!;
          }
          // Built assets missing (a source checkout that never built the app): the old page keeps `/`, and
          // `/p/<key>/tasks/<id>` falls back to that workspace's legacy task page.
          const project = /^\/p\/([^/]+)(?:\/tasks\/([^/]+)|\/(review))?\/?$/.exec(url.pathname);
          if (project !== null) {
            let workspace: { path: string };
            try { workspace = await resolveWorkspaceKey(decodeURIComponent(project[1]!)); } catch (error) {
              if (error instanceof QualifiedIdError) return workspacePage(400, rejectedWorkspaceBody(url.pathname, error.message, active.root));
              throw error;
            }
            const next = new URL(url);
            next.searchParams.set(WORKSPACE_PARAM, workspace.path);
            const legacyTarget = project[2] !== undefined ? `/legacy/tasks/${project[2]}` : project[3] !== undefined ? "/legacy/review" : "/legacy/";
            return workspaceLink(request, next, workspace.path, false, (_root, rest) => `${legacyTarget}${rest}`);
          }
          if (url.pathname !== "/") return seeOther(`/legacy/${url.search}`);
        }
        const shell = embeddedLegacy.appHtml !== null ? await Bun.file(String(embeddedLegacy.appHtml)).text() : await readFile(shellPath(), "utf8");
        return new Response(shell, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      // Built-app files (`/_app/*`, favicon): only the new app owns them.
      if (request.method === "GET" && legacyPath === null && url.pathname !== "/api/status" && !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/assets/") && url.pathname !== "/events") {
        const asset = await appFile(url.pathname, appDist);
        if (asset !== null) return asset;
      }
      if (request.method === "GET" && url.pathname === "/assets/review-island.js") {
        const bundle = await islandBundleFor(dev);
        if (bundle === null) return json({ error: { kind: "runtime", message: "review island bundle failed to build" } }, 500);
        return new Response(bundle, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/events") {
        let generation = shellGeneration;
        // Long-lived stream: Bun's default 10s idle timeout would otherwise cut it.
        httpServer.timeout(request, 0);
        let drop = (): void => {};
        const stream = new ReadableStream<Uint8Array>({
          start: (controller) => {
            const encoder = new TextEncoder();
            let tick: ReturnType<typeof setInterval> | undefined;
            // A stream can close without the abort signal (client cancel,
            // server-side timeout); the waiter must leave the broadcast list
            // then, or the next frame throws on a closed controller.
            const waiter = (chunk: string): void => {
              try { controller.enqueue(encoder.encode(chunk)); } catch { drop(); }
            };
            drop = (): void => {
              clearInterval(tick);
              reloadWaiters = reloadWaiters.filter((entry) => entry !== waiter);
              try { controller.close(); } catch { /* already closed */ }
            };
            waiter(`retry: 2000\n\n`);
            reloadWaiters.push(waiter);
            tick = setInterval(() => {
              if (shellGeneration !== generation) {
                generation = shellGeneration;
                waiter(`data: reload\n\n`);
              }
            }, 250);
            // Idleness guard: the SSE channel only matters while the page is open.
            request.signal.addEventListener("abort", () => drop());
          },
          cancel: () => drop(),
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
      }
      if (request.method === "POST" && url.pathname === "/api/rpc") {
        // 1 MiB body cap: RPC params are small JSON documents; anything larger
        // is abuse (blobs go through the evidence attachment path instead).
        const raw = await request.text();
        if (raw.length > 1_048_576) return json({ error: { kind: "invalid_params", message: "rpc body exceeds 1 MiB" } }, 413);
        let parsed: unknown;
        try { parsed = JSON.parse(raw); } catch {
          return json({ error: { kind: "invalid_params", message: "body must be valid JSON" } }, 400);
        }
        const envelope = (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}) as Record<string, unknown>;
        if (!("method" in envelope) || typeof envelope.method !== "string") {
          return json({ error: { kind: "invalid_params", message: "method is required" } }, 400);
        }
        if (!("v" in envelope) || typeof envelope.v !== "number") {
          return json({ error: { kind: "invalid_params", message: "v (protocol version) must be a number" } }, 400);
        }
        if ("root" in envelope) {
          return json({ error: { kind: "invalid_params", message: "root is injected server-side and must be omitted" } }, 400);
        }
        const params = "params" in envelope && envelope.params !== null && typeof envelope.params === "object" && !Array.isArray(envelope.params)
          ? envelope.params as Record<string, unknown>
          : {};
        // W10: `x-tk-project: <key>` names the project; without it the active workspace answers (legacy page).
        const projectKey = request.headers.get(PROJECT_HEADER)?.trim() ?? "";
        if (projectKey === ALL_PROJECTS) {
          // No root: a fan-out verb answers for every registered project ({ workspaces, skipped }); others fail root_invalid.
          const rootless: RpcRequest = { v: envelope.v, method: envelope.method, params, ...(typeof envelope.id === "string" ? { id: envelope.id } : {}) };
          const outcome = await dispatchRpc(rootless, provideByRoot, { actor }, allProjects);
          return json(rpcResponse(rootless, outcome), outcome.ok ? 200 : errorStatus(outcome.error.kind));
        }
        const target = projectKey === "" ? active : await resolveProject(projectKey);
        if (target === null) return json({ error: { kind: "project_unknown", message: `no registered project ${JSON.stringify(projectKey)} — run tk in that workspace once, or see tk workspaces` } }, 404);
        const rpcRequest: RpcRequest = {
          v: envelope.v,
          method: envelope.method,
          // tasks-qliz: the active workspace (no project header), so RPC follows POST /api/open repoints.
          root: target.root,
          params,
          ...(typeof envelope.id === "string" ? { id: envelope.id } : {}),
        };
        const outcome = await dispatchRpc(rpcRequest, async () => ({ surface: target.surface, dispose: async () => {} }), { actor });
        return json(rpcResponse(rpcRequest, outcome), outcome.ok ? 200 : errorStatus(outcome.error.kind));
      }
      if (request.method === "GET" && url.pathname === "/api/events") {
        const after = Number(url.searchParams.get("after") ?? "0");
        if (!Number.isInteger(after) || after < 0) return json({ error: { kind: "invalid_params", message: "after must be a non-negative integer" } }, 400);
        const kindsParam = url.searchParams.get("kinds");
        const kinds = kindsParam === null ? undefined : kindsParam.split(",").map((k) => k.trim()).filter((k) => k !== "");
        // Straight from the active workspace's log: `seq` is the durable log seq,
        // so nothing is ever evicted (`dropped` stays 0 for client compatibility).
        // Legacy kind names map through the alias table; a page holds at most 512.
        const wanted = normalizeKinds(kinds);
        const lines = await readEvents(active.surface.store.tasksDir, { after });
        const events = lines
          .filter((line) => wanted === undefined || wanted.includes(line.type))
          .slice(0, EVENTS_PAGE_LIMIT)
          .map(toWatchEvent);
        return json({ events, dropped: 0, workspace: active.root });
      }
      if (request.method === "GET" && url.pathname === "/api/board") {
        const board = await call("board.get");
        if (!board.ok) return json({ error: board.error }, errorStatus(board.error.kind));
        return json(board.value);
      }
      const blobMatch = /^\/api\/issue\/([^/]+)\/blob\/([^/]+)$/.exec(url.pathname);
      if (request.method === "GET" && blobMatch !== null) {
        const id = decodeURIComponent(blobMatch[1]!);
        const ref = decodeURIComponent(blobMatch[2]!);
        // W10: an <img> cannot send headers, so the blob URL names its project as `?project=<key>` (the header works too).
        const blobKey = (url.searchParams.get("project") ?? request.headers.get(PROJECT_HEADER) ?? "").trim();
        const blobTarget = blobKey === "" ? active : await resolveProject(blobKey);
        if (blobTarget === null) return json({ error: { kind: "project_unknown", message: `no registered project ${JSON.stringify(blobKey)}` } }, 404);
        const outcome = await blobTarget.surface.evidenceRead(id, ref);
        if (!outcome.ok) return json({ error: outcome.error }, 500);
        const content = outcome.value;
        if (content === null) return json({ error: { kind: "runtime", message: `no stored blob for ${ref}` } }, 404);
        return new Response(content.bytes as unknown as BodyInit, { headers: { "content-type": content.meta.mime, "cache-control": "no-store", ...BLOB_SECURITY_HEADERS } });
      }
      const issueMatch = /^\/api\/issue\/([^/]+)(\/[a-z-]+)?$/.exec(url.pathname);
      if (request.method === "POST" && issueMatch !== null) {
        const id = decodeURIComponent(issueMatch[1]!);
        const action = issueMatch[2] ?? "";
        const input = await body();
        const text = (key: string): string | undefined => { const value = input[key]; return typeof value === "string" ? value : undefined; };
        const outcome = await (async (): Promise<RpcOutcome> => {
          if (action === "/comment") return call("issue.comment", { id, body: text("text") ?? "" });
          if (action === "/detach-blob") return call("issue.detachBlob", { id, ref: text("ref") ?? "" });
          if (action === "/claim") return call("issue.claim", { id });
          if (action === "/archive") return call("issue.archive", { id });
          if (action === "/unarchive") return call("issue.unarchive", { id });
          if (action === "/sprint-add") return call("sprint.add", { id });
          if (action === "/sprint-remove") return call("sprint.remove", { id });
          const patch: Record<string, unknown> = {};
          if (input["title"] !== undefined) patch["title"] = text("title");
          if (input["description"] !== undefined) patch["description"] = text("description");
          if (input["status"] !== undefined) patch["status"] = text("status");
          if (input["priority"] !== undefined) patch["priority"] = Number(input["priority"]);
          if (input["assignee"] !== undefined) patch["assignee"] = input["assignee"] === null ? null : text("assignee");
          return call("issue.update", { id, ...patch });
        })();
        if (!outcome.ok) return json({ error: outcome.error }, errorStatus(outcome.error.kind));
        return json({ ok: true });
      }
      if (request.method === "POST" && url.pathname === "/api/sprint/start") {
        const input = await body();
        const started = await call("sprint.start", { name: typeof input["name"] === "string" ? input["name"] : "", carry: input["carry"] === true });
        if (!started.ok) return json({ error: started.error }, errorStatus(started.error.kind));
        const value = started.value as { sprint: unknown; moved: unknown };
        return json({ ok: true, sprint: value.sprint, moved: value.moved });
      }
      if (request.method === "POST" && url.pathname === "/api/sprint/close") {
        const closed = await call("sprint.close");
        if (!closed.ok) return json({ error: closed.error }, errorStatus(closed.error.kind));
        const value = closed.value as { sprint: unknown; moved: unknown };
        return json({ ok: true, sprint: value.sprint, moved: value.moved });
      }
      const reviewParts = url.pathname.startsWith("/api/review/")
        ? url.pathname.split("/").filter((part) => part !== "")
        : null;
      if (reviewParts !== null) {
        // Legacy REST skin over `reviewOps` (@tasks/review/data), the same operations the review.* verbs call.
        const rid = decodeURIComponent(reviewParts[2] ?? "");
        const sub = reviewParts[3] ?? "";
        const ops = reviewOps(active.surface);
        const reply = <T>(outcome: ReviewOpOutcome<T>, wrap: (value: T) => unknown = (value) => value): Response => {
          if (outcome.ok) return json(wrap(outcome.value));
          const { kind, message } = outcome.error;
          return json({ error: { kind: kind === "not_found" || kind === "validation" ? "runtime" : kind, message } }, kind === "not_found" || kind === "missing" ? 404 : 400);
        };
        const unsupported = (): Response => json({ error: { kind: "runtime", message: "unsupported method" } }, 405);
        // Unknown routes still 404 on an unknown task first, as before.
        if ((await issueWire(rid)) === null) return json({ error: { kind: "runtime", message: `no issue ${rid}` } }, 404);
        if (sub === "" && request.method === "GET") return reply(await ops.get(rid));
        if (sub === "taskview" && request.method === "GET") return reply(await ops.taskview(rid));
        if (sub === "file" && (request.method === "GET" || request.method === "PUT")) {
          const path = url.searchParams.get("path") ?? "";
          if (request.method === "GET") return reply(await ops.fileRead(rid, { path, side: url.searchParams.get("side"), render: url.searchParams.get("render") }));
          const input = await body();
          return reply(await ops.fileWrite(rid, { path, contents: input["contents"] }), () => ({ ok: true }));
        }
        if (sub === "commit" && request.method === "POST") {
          const input = await body();
          return reply(await ops.commit(rid, typeof input["message"] === "string" ? input["message"] : ""), (value) => ({ ok: true, sha: value.sha, report: value.report }));
        }
        if (sub === "pr" && request.method === "POST") return reply(await ops.pr(rid), (value) => ({ ok: true, op: value.op, pr: value.pr }));
        if (sub === "comments" && reviewParts[4] === "send" && request.method === "POST") {
          // Explicit batched send: open -> sent, delivered as cards. Optional {ids} narrows the batch.
          const input = await body();
          return reply(await ops.send(rid, Array.isArray(input["ids"]) ? input["ids"].filter((entry): entry is string => typeof entry === "string") : undefined));
        }
        if (sub === "threads") {
          const threadId = reviewParts[4] === undefined ? null : decodeURIComponent(reviewParts[4]);
          const tail = reviewParts[5] === undefined ? null : decodeURIComponent(reviewParts[5]);
          if (request.method === "GET") return reply(await ops.threadList(rid));
          if (threadId === null) return request.method === "POST" ? reply(await ops.threadCreate(rid, await body())) : unsupported();
          const input = await body();
          if (request.method === "POST" && tail === null) return reply(await ops.threadReply(rid, threadId, input["body"]));
          if (request.method === "POST" && tail === "status") return reply(await ops.threadSetStatus(rid, threadId, input["status"]));
          if (request.method === "POST" && tail === "resolve") {
            try { return json(await reviewThreads(active.surface.store).setResolved(rid, threadId, { resolved: input["resolved"] === true })); }
            catch (cause) { if (cause instanceof ReviewCommentStoreError) return json({ error: { kind: "runtime", message: cause.message } }, 404); throw cause; }
          }
          if (request.method === "PUT" && tail !== null) return reply(await ops.threadEditComment(rid, threadId, tail, input["body"]));
          return unsupported();
        }
        return json({ error: { kind: "runtime", message: `unknown review route ${sub}` } }, 404);
      }
      if (request.method === "POST" && url.pathname === "/api/issue") {
        const input = await body();
        const created = await call("issue.create", { title: typeof input["title"] === "string" ? input["title"] : "", priority: typeof input["priority"] === "number" ? input["priority"] : 2 });
        if (!created.ok) return json({ error: created.error }, errorStatus(created.error.kind));
        const value = created.value as { id: string };
        return json({ ok: true, id: value.id });
      }
      return json({ error: { kind: "not_found", message: `no route: ${request.method} ${url.pathname}` } }, 404);
      },
    });
  } catch {
    stopWatching?.();
    if (active.owned) await active.surface.store.close();
    // Bun reports every failed listen as EADDRINUSE. A host that is not one
    // of this machine's addresses is not a busy port, so say which it was.
    if (!isWildcardHost(host) && !isLoopbackHost(host) && !localAddresses().has(host)) {
      throw new Error(`cannot listen on ${host} port ${port} — --host must be an address of this machine (127.0.0.1, one of its LAN addresses, or 0.0.0.0 for every interface)${isIP(host) === 0 ? "; a hostname must resolve to one, and the port must be free" : ""}`);
    }
    throw new PortBusyError(port, null);
  }
  const url = webUrl(host, server.port ?? port);
  publishWs = (message) => { server.publish(wsTopic, message); };

  // Replace-by-id registration: the fixed `web` id makes the row a singleton per workspace.
  await registerRuntime(tasksDir, {
    id: WEB_RUNTIME_ID,
    kind: "web",
    pid: process.pid,
    port: server.port ?? port,
    host,
    url,
    workspace: options.root,
    startedAt,
  });
  const status = (): WebServerStatus => ({
    tk: "web",
    workspace: active.root,
    workspaces,
    pid: process.pid,
    port: server.port ?? port,
    host,
    url,
    startedAt,
    dev,
  });

  /**
   * The workspace a raw path names, validated the way the CLI discovers one: a
   * subdirectory of a workspace resolves to its enclosing root; anything
   * without a `.tasks` ancestor is rejected before openStorage can fabricate a
   * fresh empty workspace. Read-only — shared by POST /api/open and `?ws=` links.
   */
  const discoverWorkspace = async (rawPath: unknown): Promise<{ ok: true; root: string } | { ok: false; message: string }> => {
    if (typeof rawPath !== "string" || rawPath.length === 0) return { ok: false, message: "path must be a non-empty string" };
    const root = resolve(rawPath);
    if (root === active.root) return { ok: true, root };
    const discovered = await rootFrom(root);
    if (discovered === null) return { ok: false, message: `not a tasks workspace: no .tasks at or above ${root}` };
    return { ok: true, root: discovered };
  };

  /**
   * Rewrites a qualified address to a plain `?ws=` one: `/p/<key>/tasks/<id>…`, `/tasks/<key>:<id>`, or any
   * `review=<key>:<id>,…`. Review entries for the addressed workspace become plain ids; entries naming another
   * workspace are dropped (one page shows one workspace). Null when the address is not qualified.
   */
  const qualifiedAddress = async (url: URL, built: boolean): Promise<{ url: URL; root: string } | { error: string } | null> => {
    // `/legacy/…` carries the same page routes; the rewrite keeps the prefix. While the new app is built, every
    // `/p/<key>/tasks/<id>[/diff|/file]` is its own route (the review screens live there), so it is not rewritten;
    // unbuilt, those routes fall back to the legacy page, so they are rewritten like the others.
    const legacyPrefix = url.pathname.startsWith("/legacy/") ? "/legacy" : "";
    const path = url.pathname.slice(legacyPrefix.length);
    const project = legacyPrefix !== "" || built ? null : /^\/p\/([^/]+)(\/tasks\/[^/]+(?:\/(?:diff|file))?\/?)$/.exec(path);
    const inPath = /^\/tasks\/([^/]+?)(\/(?:diff|file))?\/?$/.exec(path);
    const pathQualified = inPath === null ? null : parseQualifiedId(decodeURIComponent(inPath[1]!));
    const reviewRaw = url.searchParams.get(REVIEW_PARAM);
    const reviewQualified = reviewRaw !== null && (!built || !path.startsWith("/p/")) && reviewRaw.split(",").some((entry) => parseQualifiedId(entry.trim()) !== null);
    if (project === null && pathQualified === null && !reviewQualified) return null;
    try {
      let key: string | null = project === null ? null : decodeURIComponent(project[1]!);
      const next = new URL(url);
      if (project !== null) next.pathname = project[2]!;
      else if (pathQualified !== null) { key = pathQualified.key; next.pathname = `${legacyPrefix}/tasks/${encodeURIComponent(pathQualified.id)}${inPath![2] ?? ""}`; }
      if (key === null && reviewRaw !== null) key = reviewRaw.split(",").map((entry) => parseQualifiedId(entry.trim())).find((q) => q !== null)?.key ?? null;
      if (key === null) return null;
      const workspace = await resolveWorkspaceKey(key);
      if (reviewRaw !== null) {
        const kept: string[] = [];
        for (const entry of reviewRaw.split(",").map((e) => e.trim()).filter((e) => e !== "")) {
          const q = parseQualifiedId(entry);
          if (q === null) kept.push(entry);
          else if ((await resolveWorkspaceKey(q.key)).path === workspace.path) kept.push(q.id);
          // The new app reviews a bundle across projects: another project's entry stays qualified for it.
          else if (built) kept.push(entry);
        }
        if (kept.length > 0) next.searchParams.set(REVIEW_PARAM, kept.join(","));
        else next.searchParams.delete(REVIEW_PARAM);
      }
      next.searchParams.set(WORKSPACE_PARAM, workspace.path);
      return { url: next, root: workspace.path };
    } catch (error) {
      if (error instanceof QualifiedIdError) return { error: error.message };
      throw error;
    }
  };

  /** Repoints the server at another tasks workspace. Invalid paths are rejected; the current one is a no-op ack. */
  const open = async (rawPath: unknown): Promise<{ ok: boolean; message?: string }> => {
    const found = await discoverWorkspace(rawPath);
    if (!found.ok) return found;
    const discovered = found.root;
    // Same workspace through a different path (e.g. a subdirectory): no-op —
    // re-running the swap would close and reopen the surface for nothing.
    if (discovered === active.root) return { ok: true };
    let surface: TasksSurface;
    try {
      surface = await createSurface({ root: discovered });
    } catch (error) {
      return { ok: false, message: `not a usable workspace: ${error instanceof Error ? error.message : String(error)}` };
    }
    // Close only surfaces we created; an injected surface stays its owner's.
    if (active.owned) await active.surface.store.close().catch(() => {});
    const previousTasksDir = join(active.root, ".tasks");
    active = { root: discovered, surface, owned: true };
    // The web registry row moves with the server: workspace-relative
    // `tk web stop`/`port` resolve through the serving workspace's own
    // registry, so a repoint must re-home the row or those commands fall
    // back to the shared default port and can hit a different instance.
    await registerRuntime(join(discovered, ".tasks"), {
      id: WEB_RUNTIME_ID,
      kind: "web",
      pid: process.pid,
      port: server.port ?? port,
      host,
      url,
      workspace: discovered,
      startedAt,
    });
    await unregisterRuntime(previousTasksDir, WEB_RUNTIME_ID).catch(() => {});
    // Picker list moves the new workspace to the front and persists; watchers
    // and open pages follow the new board.
    const next = [discovered, ...workspaces.filter((entry) => entry !== discovered)];
    workspaces.length = 0;
    workspaces.push(...next);
    void writeWebWorkspaces(join(discovered, ".tasks"), next).catch(() => {});
    void syncWorktreeWatch();
    // Both event channels follow the repoint: the old root's tail stops, the new one's starts before pages reload.
    // A project this server already held under its key becomes the active one; its extra copy would double every event.
    const absorbed = extraProjects.get(workspaceKey(discovered));
    if (absorbed !== undefined) { extraProjects.delete(workspaceKey(discovered)); absorbed.stop(); }
    await startEventTail(surface.store.tasksDir, workspaceKey(discovered));
    void recordWorkspace(discovered);
    // Keys a client asked /ws to watch must outlive the repoint: the old root is now an "extra" project.
    for (const key of watchedKeys) if (key !== workspaceKey(discovered)) void resolveProject(key);
    broadcastReload();
    return { ok: true };
  };

  /**
   * `GET <shell route>?ws=<workspace>`: a link tk printed in some workspace.
   * Any web page can make the browser GET localhost, so this state-changing
   * URL is guarded, never weaker than POST /api/open:
   *  - the path must be a real tasks workspace (`discoverWorkspace`, the same
   *    check /api/open applies) — otherwise a 400 page says why;
   *  - the repoint happens only on a navigation the user started: the browser's
   *    `Sec-Fetch-Site` is `none` (address bar, bookmark, a link opened from the
   *    terminal or another app) or `same-origin` (this UI). Anything else —
   *    `cross-site`, `same-site` (another localhost port), or no header at all —
   *    gets a confirmation page that changes nothing until the user clicks;
   *  - on success the browser is redirected to the same URL without the
   *    workspace parameter, so a later reload (every tab reloads on a repoint)
   *    cannot repoint again and two tabs can never ping-pong the server.
   * Other query parameters ride through untouched.
   */
  const workspaceLink = async (
    request: Request, url: URL, wanted: string, legacy: boolean,
    locate: (root: string, rest: string) => string,
  ): Promise<Response> => {
    const target = new URL(url);
    target.searchParams.delete(WORKSPACE_PARAM);
    if (legacy) target.searchParams.delete("path");
    const found = await discoverWorkspace(wanted);
    if (!found.ok) return workspacePage(400, rejectedWorkspaceBody(wanted, found.message, active.root));
    const location = locate(found.root, target.search);
    // The redirect names the project by its key, so the registry must know it.
    await recordWorkspace(found.root);
    if (found.root === active.root) return seeOther(location);
    const site = request.headers.get("sec-fetch-site");
    if (site !== "none" && site !== "same-origin") return workspacePage(200, confirmWorkspaceBody(found.root, active.root, location));
    const opened = await open(found.root);
    if (!opened.ok) return workspacePage(400, rejectedWorkspaceBody(wanted, opened.message ?? "invalid path", active.root));
    return seeOther(location);
  };

  // Ownership proof: on macOS a second listener can "bind" a taken port without
  // error while the kernel keeps routing traffic to the original owner, so only
  // a live HTTP answer carrying our own pid proves we actually serve this port.
  // Runs after `status` is defined — the probe exercises the real /api/status route.
  const owned = await probeWebServer(webProbeUrl(host, server.port ?? port));
  if (owned === null || owned.pid !== process.pid) {
    options.onStopped?.();
    stopWatching?.();
    await server.stop(true);
    await unregisterRuntime(tasksDir, WEB_RUNTIME_ID);
    if (active.owned) await active.surface.store.close();
    throw new PortBusyError(port, owned);
  }

  const stopServer = async (): Promise<void> => {
    // The HTTP /api/stop route calls this directly, so it is the only hook that
    // covers every stop path — a hosting daemon must drop its reference here.
    options.onStopped?.();
    stopWatching?.();
    reloadWaiters = [];
    publishWs = () => {};
    crossTail?.stop();
    crossTail = null;
    for (const project of extraProjects.values()) project.stop();
    extraProjects.clear();
    await server.stop(true);
    await unregisterRuntime(tasksDir, WEB_RUNTIME_ID);
    if (active.owned) await active.surface.store.close();
  };
  return {
    port: server.port ?? 0,
    host,
    url,
    status,
    open,
    close: stopServer,
  };
};

export type { SurfaceError };

/** Opens `url` in the default browser (macOS `open`; silently absent elsewhere). */
export const launchBrowser = (url: string): void => {
  try { Bun.spawn(["open", url], { stdout: "ignore", stderr: "ignore" }); }
  catch { /* non-macOS: user opens the URL themselves */ }
};
