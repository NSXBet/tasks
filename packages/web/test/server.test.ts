import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseReviewParam, REVIEW_PARAM, reviewLink } from "@tasks/domain";
import { PROTOCOL_VERSION } from "@tasks/rpc";
import { listWorkspaces, readRuntimeRegistry, recordWorkspace, workspaceKey } from "@tasks/surface";
import { EVENTS_PAGE_LIMIT, PortBusyError, startWebServer } from "../src/server";

const workspaces: string[] = [];
function workspace(): string {
  const value = mkdtempSync(join(tmpdir(), "tk-web-"));
  mkdirSync(join(value, ".beads"), { recursive: true });
  workspaces.push(value);
  return value;
}
const init = async (root: string): Promise<void> => {
  const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "../../cli/src/tk.ts"), "-C", root, "init", "--json"], { stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
};
/** A stand-in for the built app: an index page and one hashed asset. */
const fakeDist = (): string => {
  const dist = mkdtempSync(join(tmpdir(), "tk-web-dist-"));
  workspaces.push(dist);
  mkdirSync(join(dist, "_app"));
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>new app</title>");
  return dist;
};
afterEach(() => { while (workspaces.length) rmSync(workspaces.pop()!, { recursive: true, force: true }); });

describe("tk web server", () => {
  it("invokes onStopped when the HTTP /api/stop route tears the server down", async () => {
    const root = workspace();
    await init(root);
    let stopped = 0;
    const server = await startWebServer({ appDist: null, root, port: 0, onStopped: () => { stopped++; } });
    try {
      expect(stopped).toBe(0);
      const ack = await fetch(`${server.url}/api/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      expect(ack.status).toBe(200);
      // The route acks first and tears down on a timer — poll for the hook, then
      // verify the listening socket is actually gone.
      const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
      for (let i = 0; i < 50 && stopped === 0; i++) await delay(20);
      expect(stopped).toBe(1);
      await expect(fetch(`${server.url}/api/board`)).rejects.toThrow();
    } finally {
      await server.close(); // idempotent after a route-driven stop
    }
  });

  it("answers 404 JSON for unknown routes", async () => {
    const root = workspace();
    await init(root);
    const server = await startWebServer({ appDist: null, root, port: 0 });
    try {
      const missing = await fetch(`${server.url}/api/nope`);
      expect(missing.status).toBe(404);
      const error = (await missing.json()) as { readonly error: { readonly kind: string } };
      expect(error.error.kind).toBe("not_found");
      // The old page's hand-written routes are gone with it.
      for (const gone of ["/api/board", "/api/review/tk-1", "/api/review/tk-1/taskview", "/events", "/assets/review-island.js"]) {
        const res = await fetch(`${server.url}${gone}`);
        expect(res.status, gone).toBe(404);
        expect(((await res.json()) as { error: { kind: string } }).error.kind, gone).toBe("not_found");
      }
      const gonePost = await fetch(`${server.url}/api/issue`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "x" }) });
      expect(gonePost.status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it("refuses the port another tk web server already serves", async () => {
    const root = workspace();
    await init(root);
    const first = await startWebServer({ appDist: null, root, port: 0 });
    try {
      const busyPort = Number(new URL(first.url).port);
      await expect(startWebServer({ appDist: null, root, port: busyPort })).rejects.toThrow(PortBusyError);
    } finally {
      await first.close();
    }
  });

  it("refuses a port squatted by a foreign process instead of binding invisibly", async () => {
    const root = workspace();
    await init(root);
    const squatter = Bun.serve({ port: 0, fetch: () => new Response("not tk") });
    try {
      await expect(startWebServer({ appDist: null, root, port: squatter.port })).rejects.toThrow(PortBusyError);
    } finally {
      squatter.stop(true);
    }
  });

  it("serves POST /api/rpc with the server-injected root", async () => {
    const root = workspace();
    await init(root);
    const server = await startWebServer({ appDist: null, root, port: 0 });
    try {
      const rpc = async (body: unknown): Promise<{ status: number; body: unknown }> => {
        const response = await fetch(`${server.url}/api/rpc`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
      };
      const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

      // tk wire envelope: { v, id?, ok, value } | { v, id?, ok:false, error: { kind, message } }.
      const ok = await rpc({ v: PROTOCOL_VERSION, id: "c1", method: "issue.list", params: {} });
      expect(ok.status).toBe(200);
      expect(isObject(ok.body) && ok.body["v"]).toBe(PROTOCOL_VERSION);
      expect(isObject(ok.body) && ok.body["id"]).toBe("c1"); // correlation id echoed
      expect(isObject(ok.body) && ok.body["ok"]).toBe(true);
      // Verb handlers unwrap the surface Result, so value is the issue array itself.
      expect(isObject(ok.body) && Array.isArray(ok.body["value"])).toBe(true);
      const noId = await rpc({ v: PROTOCOL_VERSION, method: "issue.list" });
      expect(isObject(noId.body) && "id" in noId.body).toBe(false);

      expect((await rpc({ v: PROTOCOL_VERSION })).status).toBe(400); // method missing
      expect((await rpc({ method: "issue.list" })).status).toBe(400); // v missing
      expect((await rpc({ v: PROTOCOL_VERSION, method: "issue.list", root: "/elsewhere" })).status).toBe(400); // root injected server-side
      const unknownVerb = await rpc({ v: PROTOCOL_VERSION, method: "issue.undef" });
      expect(unknownVerb.status).toBe(400);
      const unknownVerbError = isObject(unknownVerb.body) ? unknownVerb.body["error"] : undefined;
      expect(isObject(unknownVerbError) && unknownVerbError["kind"]).toBe("method_unknown");
      const badJson = await fetch(`${server.url}/api/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: "{nope" });
      expect(badJson.status).toBe(400);
      const oversized = await fetch(`${server.url}/api/rpc`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ v: PROTOCOL_VERSION, method: "issue.list", params: { pad: "x".repeat(1_048_600) } }),
      });
      expect(oversized.status).toBe(413);
    } finally {
      await server.close();
    }
  });

  it("serves GET /api/events from the workspace log, including the server's own RPC writes", async () => {
    const root = workspace();
    await init(root);
    const server = await startWebServer({ appDist: null, root, port: 0 });
    try {
      const created = await fetch(`${server.url}/api/rpc`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ v: PROTOCOL_VERSION, method: "issue.create", params: { title: "log test" } }),
      });
      expect(created.status).toBe(200);
      const id = ((await created.json()) as { value: { id: string } }).value.id;

      // The recorder appends after commit, so the line is on the log by the time the RPC answers.
      const page = async (query: string): Promise<{ events: { seq: number; kind: string; issueId?: string }[]; dropped: number; workspace: string }> =>
        (await (await fetch(`${server.url}/api/events?${query}`)).json()) as { events: { seq: number; kind: string; issueId?: string }[]; dropped: number; workspace: string };
      const all = await page("after=0");
      expect(all.dropped).toBe(0);
      expect(all.workspace).toBe(root);
      expect(all.events.map((e) => [e.kind, e.issueId])).toEqual([["task.created", id]]);
      const seqs = all.events.map((e) => e.seq);
      expect((await page(`after=${Math.max(...seqs)}`)).events).toEqual([]);
      // A legacy kind name maps through the alias table.
      expect((await page("after=0&kinds=issue.created")).events.map((e) => e.kind)).toEqual(["task.created"]);
      expect((await page("after=0&kinds=issue.deleted")).events).toEqual([]);
      expect(EVENTS_PAGE_LIMIT).toBe(512);
    } finally {
      await server.close();
    }
  });

  it("repoints the live server at another workspace via POST /api/open", async () => {
    const first = workspace();
    await init(first);
    const second = workspace();
    await init(second);
    const server = await startWebServer({ appDist: null, root: first, port: 0 });
    try {
      const status = (await (await fetch(`${server.url}/api/status`)).json()) as { readonly workspace: string; readonly workspaces: readonly string[] };
      expect(status.workspace).toBe(first);
      expect(status.workspaces).toEqual([first]);

      const opened = await fetch(`${server.url}/api/open`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: second }) });
      expect(opened.status).toBe(200);
      const ack = (await opened.json()) as { readonly ok: boolean; readonly workspace: string; readonly workspaces: readonly string[] };
      expect(ack.ok).toBe(true);
      expect(ack.workspace).toBe(second);
      // The known list now remembers both; the served workspace flipped.
      expect(ack.workspaces).toContain(first);
      expect(ack.workspaces).toContain(second);

      expect(((await fetch(`${server.url}/api/status`)).json() as Promise<{ readonly workspace: string }>)).resolves.toMatchObject({ workspace: second });

      const rejected = await fetch(`${server.url}/api/open`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "/definitely/not/a/workspace" }) });
      expect(rejected.status).toBe(400);
      const error = (await rejected.json()) as { readonly error: { readonly message: string } };
      expect(error.error.message).toBeTruthy();

      // A subdirectory of a workspace resolves to its enclosing root (CLI-identical discovery).
      const sub = mkdirSync(join(second, "sub"), { recursive: true });
      const viaSub = await fetch(`${server.url}/api/open`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: sub }) });
      expect(viaSub.status).toBe(200);
      expect(((await viaSub.json()) as { readonly workspace: string }).workspace).toBe(second);

      // The web registry row moves with the server: the new workspace's registry
      // names the live instance, the old one holds nothing — workspace-relative
      // `tk web stop`/`port` must resolve through the serving workspace.
      const moved = (await readRuntimeRegistry(join(second, ".tasks"))).find((row) => row.kind === "web");
      expect(moved?.url).toBe(server.url);
      const stale = (await readRuntimeRegistry(join(first, ".tasks"))).find((row) => row.kind === "web");
      expect(stale).toBeUndefined();
    } finally {
      await server.close();
    }
  });

  it("a review link (?review=a,b,c) lands on the app's task page and survives the ?ws= redirect", async () => {
    const root = workspace();
    await init(root);
    const server = await startWebServer({ appDist: fakeDist(), root, port: 0 });
    try {
      const link = reviewLink(["tk-1", "tk-2", "tk-3"], server.url, root)!;
      expect(link).toBe(`${server.url}/tasks/tk-1?review=tk-1,tk-2,tk-3&ws=${root}`);
      // Opened from the terminal: the active workspace is a plain redirect that keeps the review list.
      const opened = await fetch(link, { redirect: "manual", headers: { "sec-fetch-site": "none" } });
      expect(opened.status).toBe(303);
      const location = opened.headers.get("location")!;
      expect(location).toBe(`/p/${workspaceKey(root)}/tasks/tk-1?review=tk-1%2Ctk-2%2Ctk-3`);
      expect(parseReviewParam(new URL(location, server.url).searchParams.get(REVIEW_PARAM))).toEqual(["tk-1", "tk-2", "tk-3"]);
      const page = await fetch(`${server.url}${location}`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("new app");
    } finally {
      await server.close();
    }
  });

  it("qualified addresses: /p/<key>/tasks/<id>/diff, /tasks/<key>:<id> and review=<key>:<id> settle the workspace, then land on the app's /p/<key>/… page", async () => {
    const first = workspace();
    await init(first);
    const second = workspace();
    await init(second);
    const keyOf = async (root: string): Promise<string> => {
      await recordWorkspace(root); // `init` runs before any workspace exists, so it records nothing
      const found = (await listWorkspaces()).find((w) => realpathSync(w.path) === realpathSync(root));
      expect(found, `registry has ${root}`).toBeDefined();
      return found!.key;
    };
    const [k1, k2] = [await keyOf(first), await keyOf(second)];
    const server = await startWebServer({ root: first, port: 0, appDist: fakeDist() });
    const served = async (): Promise<string> => realpathSync(((await (await fetch(`${server.url}/api/status`)).json()) as { readonly workspace: string }).workspace);
    const nav = { redirect: "manual", headers: { "sec-fetch-site": "none" } } as const;
    try {
      // `/p/<key>/tasks/<id>/diff` is the app's own route: served as-is, nothing switched.
      const direct = await fetch(`${server.url}/p/${k2}/tasks/tk-1/diff?file=a.ts`, nav);
      expect(direct.status).toBe(200);
      expect(await served()).toBe(realpathSync(first));
      const opened = await fetch(`${server.url}/tasks/${k2}:tk-1/diff?file=a.ts`, nav);
      expect(opened.status).toBe(303);
      expect(opened.headers.get("location")).toBe(`/p/${k2}/tasks/tk-1/diff?file=a.ts`);
      expect(await served()).toBe(realpathSync(second));

      // review=<key>:<id>,... : same-workspace entries become plain ids, other workspaces' entries stay qualified (the app reviews a bundle across projects), plain stay.
      const review = await fetch(`${server.url}/tasks/tk-1?review=${k1}:tk-1,${k2}:tk-2,tk-3`, nav);
      expect(review.status).toBe(303);
      expect(review.headers.get("location")).toBe(`/p/${k1}/tasks/tk-1?review=tk-1%2C${k2}%3Atk-2%2Ctk-3`);
      expect(await served()).toBe(realpathSync(first));

      // `/tasks/<key>:<id>` is the same page by another spelling; a unique key prefix resolves too.
      const colon = await fetch(`${server.url}/tasks/${k2}:tk-1/file?path=a.ts`, nav);
      expect(colon.headers.get("location")).toBe(`/p/${k2}/tasks/tk-1/file?path=a.ts`);
      expect(await served()).toBe(realpathSync(second));

      // Unknown key: a clear 400 page, no switch.
      const unknown = await fetch(`${server.url}/tasks/nope-000000:tk-1`, nav);
      expect(unknown.status).toBe(400);
      expect(await unknown.text()).toContain("unknown workspace key");
      expect(await served()).toBe(realpathSync(second));

      // Plain ids and ?ws= links open the app: the served workspace's key, or the one the link names.
      expect((await fetch(`${server.url}/tasks/tk-1`, { redirect: "manual" })).headers.get("location")).toBe(`/p/${k2}/tasks/tk-1`);
      expect((await fetch(`${server.url}/tasks/tk-1?ws=${encodeURIComponent(first)}`, nav)).headers.get("location")).toBe(`/p/${k1}/tasks/tk-1`);
      expect(await served()).toBe(realpathSync(first));
    } finally {
      await server.close();
    }
  });

  it("repoints by URL: a ?ws= link the user opened switches before the shell loads, then drops the parameter", async () => {
    const first = workspace();
    await init(first);
    const second = workspace();
    await init(second);
    const server = await startWebServer({ appDist: fakeDist(), root: first, port: 0 });
    const served = async (): Promise<string> => ((await (await fetch(`${server.url}/api/status`)).json()) as { readonly workspace: string }).workspace;
    const [k1, k2] = [workspaceKey(first), workspaceKey(second)];
    try {
      // A link opened from the terminal / address bar: Sec-Fetch-Site none. Extra query params ride through.
      const link = `${server.url}/tasks/tk-1/diff?file=a.ts&ws=${encodeURIComponent(second)}&tasks=tk-1,tk-2`;
      const opened = await fetch(link, { redirect: "manual", headers: { "sec-fetch-site": "none" } });
      expect(opened.status).toBe(303);
      expect(opened.headers.get("location")).toBe(`/p/${k2}/tasks/tk-1/diff?file=a.ts&tasks=tk-1%2Ctk-2`);
      expect(await served()).toBe(second);
      // The bookkeeping /api/open does: known list and the registry row follow the switch.
      expect(((await (await fetch(`${server.url}/api/status`)).json()) as { readonly workspaces: readonly string[] }).workspaces).toEqual([second, first]);
      expect((await readRuntimeRegistry(join(second, ".tasks"))).find((row) => row.kind === "web")?.url).toBe(server.url);

      // Same-origin navigation (the UI itself) switches too; the active workspace is a plain redirect.
      const back = await fetch(`${server.url}/list?ws=${encodeURIComponent(first)}`, { redirect: "manual", headers: { "sec-fetch-site": "same-origin" } });
      expect(back.status).toBe(303);
      expect(back.headers.get("location")).toBe(`/p/${k1}/list`);
      expect(await served()).toBe(first);
      const noop = await fetch(`${server.url}/tasks/tk-1?ws=${encodeURIComponent(first)}`, { redirect: "manual" });
      expect(noop.status).toBe(303);
      expect(noop.headers.get("location")).toBe(`/p/${k1}/tasks/tk-1`);

      // Links without the parameter work as before: the served workspace's key, no switch.
      const plain = await fetch(`${server.url}/tasks/tk-1`, { redirect: "manual" });
      expect(plain.status).toBe(303);
      expect(plain.headers.get("location")).toBe(`/p/${k1}/tasks/tk-1`);
      // /tasks/:id/file?path= is a file, never a workspace.
      expect((await fetch(`${server.url}/tasks/tk-1/file?path=${encodeURIComponent(second)}`, { redirect: "manual", headers: { "sec-fetch-site": "none" } })).headers.get("location")).toBe(`/p/${k1}/tasks/tk-1/file?path=${encodeURIComponent(second)}`);
      expect(await served()).toBe(first);
      // The old view deep link `/board?path=<workspace>` goes through the same guarded path.
      const legacy = await fetch(`${server.url}/board?path=${encodeURIComponent(second)}`, { redirect: "manual", headers: { "sec-fetch-site": "none" } });
      expect(legacy.status).toBe(303);
      expect(legacy.headers.get("location")).toBe(`/p/${k2}/board`);
      expect(await served()).toBe(second);
    } finally {
      await server.close();
    }
  });

  it("guards repoint-by-URL: a non-workspace is a clear 400 page, a cross-site or unlabelled link only asks", async () => {
    const first = workspace();
    await init(first);
    const second = workspace();
    await init(second);
    const plainDir = mkdtempSync(join(tmpdir(), "tk-web-plain-"));
    workspaces.push(plainDir);
    const server = await startWebServer({ appDist: fakeDist(), root: first, port: 0 });
    const served = async (): Promise<string> => ((await (await fetch(`${server.url}/api/status`)).json()) as { readonly workspace: string }).workspace;
    try {
      const rejected = await fetch(`${server.url}/tasks/tk-1?ws=${encodeURIComponent(plainDir)}`, { redirect: "manual", headers: { "sec-fetch-site": "none" } });
      expect(rejected.status).toBe(400);
      expect(rejected.headers.get("content-type")).toContain("text/html");
      const page = await rejected.text();
      expect(page).toContain("Not a tasks workspace");
      expect(page).toContain("not a tasks workspace: no .tasks at or above");
      expect(await served()).toBe(first);

      // Hostile path text is escaped, never markup.
      const hostile = await fetch(`${server.url}/tasks/tk-1?ws=${encodeURIComponent("/nope/<script>alert(1)</script>")}`, { redirect: "manual", headers: { "sec-fetch-site": "none" } });
      expect(hostile.status).toBe(400);
      expect(await hostile.text()).not.toContain("<script>alert(1)");

      for (const site of ["cross-site", "same-site", null]) {
        const headers: Record<string, string> = site === null ? {} : { "sec-fetch-site": site };
        const asked = await fetch(`${server.url}/tasks/tk-1?ws=${encodeURIComponent(second)}`, { redirect: "manual", headers });
        expect(asked.status).toBe(200);
        expect(asked.headers.get("x-frame-options")).toBe("DENY");
        const body = await asked.text();
        expect(body).toContain("Switch tk web to another workspace?");
        expect(body).toContain(`href="/p/${workspaceKey(second)}/tasks/tk-1"`);
        // Nothing changed until the user clicks.
        expect(await served()).toBe(first);
      }
    } finally {
      await server.close();
    }
  });
});
