import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "@tasks/rpc";
import { recordWorkspace, workspaceKey } from "@tasks/surface";
import { PROJECT_HEADER, startWebServer } from "../src/server";

const dirs: string[] = [];
const scratch = (prefix: string): string => { const dir = mkdtempSync(join(tmpdir(), prefix)); dirs.push(dir); return dir; };
const workspace = async (): Promise<string> => {
  const root = scratch("tk-webapp-");
  mkdirSync(join(root, ".beads"), { recursive: true });
  const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "../../cli/src/tk.ts"), "-C", root, "init", "--json"], { stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
  return root;
};
/** A stand-in for the built new app: an index page and one hashed asset. */
const fakeDist = (): string => {
  const dist = scratch("tk-dist-");
  mkdirSync(join(dist, "_app"));
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>new app</title>");
  writeFileSync(join(dist, "_app", "index-abc.js"), "console.log(1)");
  return dist;
};
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const rpc = (base: string, method: string, params: unknown, project?: string): Promise<Response> =>
  fetch(`${base}/api/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(project !== undefined ? { [PROJECT_HEADER]: project } : {}) },
    body: JSON.stringify({ v: PROTOCOL_VERSION, method, params }),
  });

describe("new app at / and legacy page at /legacy/ (W15)", () => {
  it("serves the built app at /, its files and SPA routes; the old page lives under /legacy/", async () => {
    const root = await workspace();
    const server = await startWebServer({ root, port: 0, appDist: fakeDist() });
    try {
      for (const path of ["/", "/inbox", "/p/some-key-abc123/tasks/tk-1", "/p/some-key-abc123"]) {
        const res = await fetch(`${server.url}${path}`);
        expect(res.status, path).toBe(200);
        expect(await res.text(), path).toContain("<title>new app</title>");
      }
      const asset = await fetch(`${server.url}/_app/index-abc.js`);
      expect(asset.headers.get("content-type")).toContain("javascript");
      expect(asset.headers.get("cache-control")).toContain("immutable");
      expect((await fetch(`${server.url}/_app/../../etc/passwd`)).status).toBe(404);
      const legacy = await fetch(`${server.url}/legacy/`);
      expect(await legacy.text()).toContain('id="taskView"');
      // The legacy page's own pieces keep their paths: bundle, SSE, API.
      expect((await fetch(`${server.url}/assets/review-island.js`)).status).toBe(200);
      expect((await fetch(`${server.url}/api/board`)).status).toBe(200);
      // /legacy without the slash canonicalises.
      expect((await fetch(`${server.url}/legacy`, { redirect: "manual" })).headers.get("location")).toBe("/legacy/");
    } finally { await server.close(); }
  });

  it("falls back to the old page at / when the app is not built", async () => {
    const root = await workspace();
    const server = await startWebServer({ root, port: 0, appDist: null });
    try {
      const home = await fetch(`${server.url}/`);
      expect(home.status).toBe(200);
      expect(await home.text()).toContain('id="taskView"');
      const inbox = await fetch(`${server.url}/inbox`, { redirect: "manual" });
      expect(inbox.status).toBe(303);
      expect(inbox.headers.get("location")).toBe("/legacy/");
    } finally { await server.close(); }
  });

  it("old links keep resolving: task pages and /review open the legacy page, / goes to /p/<key>", async () => {
    const root = await workspace();
    const server = await startWebServer({ root, port: 0, appDist: fakeDist() });
    const key = workspaceKey(root);
    const manual = { redirect: "manual", headers: { "sec-fetch-site": "none" } } as const;
    try {
      // What `tk finish` / `tk review` print: /tasks/<id>?review=…&ws=<root>.
      const handoff = await fetch(`${server.url}/tasks/tk-1?review=tk-1,tk-2&ws=${root}`, manual);
      expect(handoff.status).toBe(303);
      // Until Review moves over (tasks-rmvi) task links open the legacy page, workspace settled first.
      expect(handoff.headers.get("location")).toBe("/legacy/tasks/tk-1?review=tk-1%2Ctk-2");
      const single = await fetch(`${server.url}/tasks/tk-1?ws=${root}`, manual);
      expect(single.headers.get("location")).toBe("/legacy/tasks/tk-1");
      const review = await fetch(`${server.url}/review?ws=${root}`, manual);
      expect(review.headers.get("location")).toBe("/legacy/review");
      expect((await fetch(`${server.url}/review`, { redirect: "manual" })).headers.get("location")).toBe("/legacy/review");
      expect((await fetch(`${server.url}/inbox?ws=${root}`, manual)).headers.get("location")).toBe("/inbox");
      const home = await fetch(`${server.url}/?ws=${root}`, manual);
      expect(home.headers.get("location")).toBe(`/p/${key}`);
      // Views and diff/file pages are not in the new app yet: they land on the old page.
      const diff = await fetch(`${server.url}/tasks/tk-1/diff?file=a.ts&ws=${root}`, manual);
      expect(diff.headers.get("location")).toBe("/legacy/tasks/tk-1/diff?file=a.ts");
      const list = await fetch(`${server.url}/list`, { redirect: "manual" });
      expect(list.headers.get("location")).toBe("/legacy/list");
      const task = await fetch(`${server.url}/tasks/tk-1?review=tk-1,tk-2`, { redirect: "manual" });
      expect(task.headers.get("location")).toBe("/legacy/tasks/tk-1?review=tk-1,tk-2");
    } finally { await server.close(); }
  });
});

describe("one address scheme with qualified ids (tasks-c2g8 x tasks-xric)", () => {
  it("/p/<key>/tasks/<id> is the new app; /p/<key>/tasks/<id>/diff|file are the new app; /tasks/<key>:<id> and plain links open /legacy/ in the right workspace", async () => {
    const first = await workspace();
    const second = await workspace();
    expect(await recordWorkspace(first)).toBe(true);
    expect(await recordWorkspace(second)).toBe(true);
    const [k1, k2] = [workspaceKey(first), workspaceKey(second)];
    const server = await startWebServer({ root: first, port: 0, appDist: fakeDist() });
    const nav = { redirect: "manual", headers: { "sec-fetch-site": "none" } } as const;
    const served = async (): Promise<string> => ((await (await fetch(`${server.url}/api/status`)).json()) as { workspace: string }).workspace;
    try {
      // The new app's task page: served as-is, never redirected, never switches the served workspace.
      const page = await fetch(`${server.url}/p/${k2}/tasks/tk-1`, nav);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("new app");
      expect(await served()).toBe(first);
      // The review screens (diff, file) are the new app's too: served as-is, the project key in the address.
      for (const sub of ["diff?file=a.ts", "file?path=a.ts", "file?evidence=ev-abc123"]) {
        const screen = await fetch(`${server.url}/p/${k2}/tasks/tk-1/${sub}`, nav);
        expect(screen.status).toBe(200);
        expect(await screen.text()).toContain("new app");
      }
      expect(await served()).toBe(first);
      // The old un-prefixed form still opens the old page, workspace settled first.
      const diff = await fetch(`${server.url}/tasks/${k2}:tk-1/diff?file=a.ts`, nav);
      expect(diff.status).toBe(303);
      expect(diff.headers.get("location")).toBe("/legacy/tasks/tk-1/diff?file=a.ts");
      expect(await served()).toBe(second);
      const colon = await fetch(`${server.url}/tasks/${k1}:tk-1?review=${k1}:tk-1,${k2}:tk-2`, nav);
      expect(colon.headers.get("location")).toBe("/legacy/tasks/tk-1?review=tk-1");
      expect(await served()).toBe(first);
      // review= alone on /review, and the same under /legacy/.
      const review = await fetch(`${server.url}/review?review=${k2}:tk-1,${k2}:tk-2`, nav);
      expect(review.headers.get("location")).toBe("/legacy/review?review=tk-1%2Ctk-2");
      expect(await served()).toBe(second);
      const viaLegacy = await fetch(`${server.url}/legacy/review?review=${k1}:tk-3`, nav);
      expect(viaLegacy.headers.get("location")).toBe("/legacy/review?review=tk-3");
      // Unknown key: a 400 page, nothing switched.
      const unknown = await fetch(`${server.url}/tasks/nope-000000:tk-1`, nav);
      expect(unknown.status).toBe(400);
      expect(await served()).toBe(first);
      // A confirmation page (no switch) for a cross-site navigation.
      const cross = await fetch(`${server.url}/tasks/${k2}:tk-1/diff`, { redirect: "manual", headers: { "sec-fetch-site": "cross-site" } });
      expect(cross.status).toBe(200);
      expect(await served()).toBe(first);
    } finally { await server.close(); }
  });

  it("without the built app, /p/<key>/tasks/<id> opens that workspace's legacy task page", async () => {
    const first = await workspace();
    const second = await workspace();
    expect(await recordWorkspace(second)).toBe(true);
    const server = await startWebServer({ root: first, port: 0, appDist: null });
    try {
      const res = await fetch(`${server.url}/p/${workspaceKey(second)}/tasks/tk-1`, { redirect: "manual", headers: { "sec-fetch-site": "none" } });
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/legacy/tasks/tk-1");
      expect(((await (await fetch(`${server.url}/api/status`)).json()) as { workspace: string }).workspace).toBe(second);
    } finally { await server.close(); }
  });

  it("x-tk-project accepts a unique key prefix (the same resolver as qualified links)", async () => {
    const first = await workspace();
    const second = await workspace();
    expect(await recordWorkspace(second)).toBe(true);
    const server = await startWebServer({ root: first, port: 0, appDist: null });
    try {
      const key = workspaceKey(second);
      const made = await (await rpc(server.url, "issue.create", { title: "by prefix" }, key)).json() as { ok: boolean; value: { id: string } };
      expect(made.ok).toBe(true);
      const prefix = key.replace(/-[0-9a-f]{6}$/, "");
      const res = await rpc(server.url, "issue.show", { id: made.value.id }, prefix);
      // The folder name may be shared with other registered workspaces (then ambiguous: 404); unique -> answers.
      const body = await res.json() as { ok: boolean };
      expect(res.status === 404 ? !body.ok : body.ok).toBe(true);
    } finally { await server.close(); }
  });
});

describe("project key on /api/rpc (W10)", () => {
  it("resolves a key through the registry, falls back to the active workspace without one, 404s an unknown key", async () => {
    const first = await workspace();
    const second = await workspace();
    expect(await recordWorkspace(second)).toBe(true);
    const server = await startWebServer({ root: first, port: 0, appDist: null });
    try {
      const made = await (await rpc(server.url, "issue.create", { title: "only in second" }, workspaceKey(second))).json() as { ok: boolean; value: { id: string } };
      expect(made.ok).toBe(true);
      const id = made.value.id;
      // The second project answers when named; the active one (first) does not have it.
      const named = await (await rpc(server.url, "issue.show", { id }, workspaceKey(second))).json() as { ok: boolean; value: { title: string } };
      expect(named.value.title).toBe("only in second");
      const fallback = await rpc(server.url, "issue.show", { id });
      expect((await fallback.json() as { ok: boolean }).ok).toBe(false);
      // The active workspace's own key is accepted too.
      expect(((await (await rpc(server.url, "board.get", {}, workspaceKey(first))).json()) as { ok: boolean }).ok).toBe(true);
      const unknown = await rpc(server.url, "board.get", {}, "nope-000000");
      expect(unknown.status).toBe(404);
      expect(((await unknown.json()) as { error: { kind: string } }).error.kind).toBe("project_unknown");
    } finally { await server.close(); }
  });
});

describe("/ws live channel (W11)", () => {
  const collect = (url: string, headers?: Record<string, string>) => {
    const frames: Array<Record<string, unknown>> = [];
    const socket = new WebSocket(url.replace("http", "ws") + "/ws", headers === undefined ? undefined : { headers } as never);
    const opened = new Promise<void>((resolve, reject) => { socket.onopen = () => resolve(); socket.onerror = () => reject(new Error("ws error")); });
    socket.onmessage = (event) => { frames.push(JSON.parse(String(event.data))); };
    const until = async (predicate: () => boolean, ms = 8000): Promise<void> => {
      const end = Date.now() + ms;
      while (!predicate() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
      expect(predicate()).toBe(true);
    };
    return { socket, frames, opened, until };
  };

  it("pushes {project, seq, type} for the active workspace and for watched projects", async () => {
    const first = await workspace();
    const second = await workspace();
    await recordWorkspace(second);
    const server = await startWebServer({ root: first, port: 0, appDist: null });
    const live = collect(server.url);
    try {
      await live.opened;
      await live.until(() => live.frames.some((f) => f["type"] === "hello"));
      expect(live.frames[0]).toMatchObject({ type: "hello", project: workspaceKey(first) });
      live.socket.send(JSON.stringify({ type: "watch", project: workspaceKey(second) }));
      await live.until(() => live.frames.some((f) => f["type"] === "watching"));
      await rpc(server.url, "issue.create", { title: "in first" });
      await rpc(server.url, "issue.create", { title: "in second" }, workspaceKey(second));
      const taskEvent = (project: string) => live.frames.find((f) => f["project"] === project && typeof f["issueId"] === "string");
      await live.until(() => taskEvent(workspaceKey(first)) !== undefined && taskEvent(workspaceKey(second)) !== undefined);
      const event = taskEvent(workspaceKey(second))!;
      expect(typeof event["type"]).toBe("string");
      expect(typeof event["seq"]).toBe("number");
    } finally { live.socket.close(); await server.close(); }
  });

  it("refuses a cross-origin upgrade", async () => {
    const root = await workspace();
    const server = await startWebServer({ root, port: 0, appDist: null });
    try {
      const res = await fetch(`${server.url}/ws`, { headers: { origin: "http://evil.example", upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" } });
      expect(res.status).toBe(403);
    } finally { await server.close(); }
  });
});
