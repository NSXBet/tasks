import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "@tasks/rpc";
import { startWebServer, type WebServer } from "../src/server";

/**
 * tasks-htre: the one request guard. Every route that changes state is driven
 * four ways — as a cross-site "simple" POST (the CSRF shape: text/plain, no
 * preflight), under a foreign Host (DNS rebinding), as this UI's own
 * same-origin fetch, and as a header-less non-browser client (CLI) — over raw
 * HTTP so the Host header is exactly what the test says.
 */
const tkBin = join(import.meta.dir, "../../cli/src/tk.ts");
const tk = (root: string, ...args: string[]): string => {
  const result = Bun.spawnSync([process.execPath, tkBin, "-C", root, ...args], { stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
  return new TextDecoder().decode(result.stdout).trim();
};
const dirs: string[] = [];
const workspace = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tk-web-guard-")));
  mkdirSync(join(dir, ".beads"), { recursive: true });
  dirs.push(dir);
  tk(dir, "init", "--json");
  return dir;
};

interface Answer { readonly status: number; readonly headers: Record<string, string | string[] | undefined>; readonly text: string; readonly json: () => { error?: { kind?: string; message?: string } } }
const send = (port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<Answer> =>
  new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path, headers: { ...headers, ...(body === undefined ? {} : { "content-length": String(Buffer.byteLength(body)) }) } }, (res) => {
      let text = "";
      res.on("data", (chunk: Buffer) => { text += chunk.toString(); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: () => JSON.parse(text) as { error?: { kind?: string; message?: string } } }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });

let first = "";
let second = "";
let id = "";
let server: WebServer;
let host = "";
beforeAll(async () => {
  first = workspace();
  second = workspace();
  id = tk(first, "q", "guarded task");
  server = await startWebServer({ appDist: null, root: first, port: 0 });
  host = `localhost:${server.port}`;
});
afterAll(async () => {
  await server.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** The attacker's reach: a no-cors fetch / form post from another site. */
const crossSite = (): Record<string, string> => ({ host, "content-type": "text/plain;charset=UTF-8", "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors", origin: "https://evil.example" });
/** DNS rebinding: the page is "same-origin" with the server, but under the attacker's name. */
const rebound = (): Record<string, string> => ({ host: `evil.example:${server.port}`, "content-type": "application/json", origin: `http://evil.example:${server.port}` });
/** This UI's own fetch (app.html `api`, the review island's `postJson`, the ?ws= confirm page). */
const sameOrigin = (): Record<string, string> => ({ host, "content-type": "application/json", "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", origin: `http://${host}` });
/** The CLI (`tk web`, `tk web stop`), curl, scripts: JSON and nothing a browser adds. */
const cli = (): Record<string, string> => ({ host, "content-type": "application/json" });

/** Every non-GET route of the server. `/api/stop` is exercised separately (it ends the server). */
const mutating = (): readonly (readonly [method: string, path: string, body: string])[] => {
  const e = encodeURIComponent(id);
  return [
    ["POST", "/api/open", JSON.stringify({ path: first })],
    ["POST", "/api/rpc", JSON.stringify({ v: PROTOCOL_VERSION, method: "issue.update", params: { id, title: "changed over rpc" } })],
    ["POST", "/api/issue", JSON.stringify({ title: "created" })],
    ["POST", `/api/issue/${e}`, JSON.stringify({ title: "changed" })],
    ["POST", `/api/issue/${e}/comment`, JSON.stringify({ text: "hello" })],
    ["POST", `/api/issue/${e}/claim`, "{}"],
    ["POST", `/api/issue/${e}/archive`, "{}"],
    ["POST", `/api/issue/${e}/unarchive`, "{}"],
    ["POST", `/api/issue/${e}/sprint-add`, "{}"],
    ["POST", `/api/issue/${e}/sprint-remove`, "{}"],
    ["POST", `/api/issue/${e}/detach-blob`, JSON.stringify({ ref: "none" })],
    ["POST", "/api/sprint/start", JSON.stringify({ name: "guard sprint" })],
    ["POST", "/api/sprint/close", "{}"],
    ["PUT", `/api/review/${e}/file?path=README.md`, JSON.stringify({ contents: "x" })],
    ["POST", `/api/review/${e}/commit`, JSON.stringify({ message: "x" })],
    ["POST", `/api/review/${e}/pr`, "{}"],
    ["POST", `/api/review/${e}/comments/send`, "{}"],
    ["POST", `/api/review/${e}/threads`, JSON.stringify({ filePath: "a.ts", body: "x", line: 1 })],
    ["POST", `/api/review/${e}/threads/t1`, JSON.stringify({ body: "x" })],
    ["POST", `/api/review/${e}/threads/t1/status`, JSON.stringify({ status: "resolved" })],
    ["POST", `/api/review/${e}/threads/t1/resolve`, JSON.stringify({ resolved: true })],
    ["PUT", `/api/review/${e}/threads/t1/c1`, JSON.stringify({ body: "x" })],
  ];
};
const expectForbidden = (answer: Answer, label: string): void => {
  expect(answer.status, label).toBe(403);
  expect(String(answer.headers["content-type"]), label).toContain("application/json");
  const error = answer.json().error;
  expect(error?.kind, label).toBe("forbidden");
  expect((error?.message ?? "").length, label).toBeGreaterThan(10);
};

describe("tk web request guard (tasks-htre)", () => {
  it("refuses a cross-site text/plain request on every mutating route, changing nothing", async () => {
    for (const [method, path, body] of mutating()) {
      // /api/open is aimed at the other workspace here: the refusal must leave the server where it was.
      const payload = path === "/api/open" ? JSON.stringify({ path: second }) : body;
      expectForbidden(await send(server.port, method, path, crossSite(), payload), `${method} ${path}`);
    }
    expectForbidden(await send(server.port, "POST", "/api/stop", crossSite(), "{}"), "POST /api/stop");
    expect(server.status().workspace).toBe(first);
    const board = await (await fetch(`${server.url}/api/board`)).json() as { issues: { id: string; title: string }[] };
    expect(board.issues.map((issue) => issue.title)).toEqual(["guarded task"]);
  });

  it("refuses a foreign Host (DNS rebinding) on every mutating route and on reads", async () => {
    for (const [method, path, body] of mutating()) {
      const payload = path === "/api/open" ? JSON.stringify({ path: second }) : body;
      expectForbidden(await send(server.port, method, path, rebound(), payload), `${method} ${path}`);
    }
    expectForbidden(await send(server.port, "POST", "/api/stop", rebound(), "{}"), "POST /api/stop");
    for (const path of ["/", "/api/status", "/api/board", "/events", "/api/events", "/assets/review-island.js", `/api/review/${id}`, `/list?ws=${encodeURIComponent(second)}`]) {
      expectForbidden(await send(server.port, "GET", path, { host: `evil.example:${server.port}`, "sec-fetch-site": "none" }), `GET ${path}`);
    }
    expect(server.status().workspace).toBe(first);
  });

  it("only loopback names count as this server, and a port in Host must be the server's own", async () => {
    // A bare name is what lune's net.request (the Luau client's transport) sends.
    for (const good of [`localhost:${server.port}`, `LOCALHOST:${server.port}`, `127.0.0.1:${server.port}`, `[::1]:${server.port}`, "localhost", "127.0.0.1"]) {
      expect((await send(server.port, "GET", "/api/status", { host: good })).status, good).toBe(200);
    }
    for (const bad of ["evil.example", `localhost:${server.port + 1}`, `localhost.evil.example:${server.port}`, `evil.localhost:${server.port}`, `127.0.0.1.nip.io:${server.port}`, `192.168.1.10:${server.port}`, `0.0.0.0:${server.port}`]) {
      expectForbidden(await send(server.port, "GET", "/api/status", { host: bad }), bad);
    }
  });

  it("refuses each cross-origin signal on its own, and a non-JSON body even from a header-less client", async () => {
    const body = JSON.stringify({ path: second });
    const cases: readonly (readonly [string, Record<string, string>])[] = [
      ["same-site (another localhost port)", { ...cli(), "sec-fetch-site": "same-site" }],
      ["cross-site with a JSON type", { ...cli(), "sec-fetch-site": "cross-site" }],
      ["foreign Origin, no fetch metadata", { ...cli(), origin: "https://evil.example" }],
      ["another localhost port as Origin", { ...cli(), origin: `http://localhost:${server.port + 1}` }],
      ["opaque Origin (sandboxed frame)", { ...cli(), origin: "null" }],
      ["text/plain, no browser headers", { host, "content-type": "text/plain" }],
      ["form post", { host, "content-type": "application/x-www-form-urlencoded" }],
      ["no content type", { host }],
      ["json-looking type", { host, "content-type": "application/jsonp" }],
    ];
    for (const [label, headers] of cases) expectForbidden(await send(server.port, "POST", "/api/open", headers, body), label);
    expect(server.status().workspace).toBe(first);
  });

  it("never approves a CORS preflight", async () => {
    const preflight = await send(server.port, "OPTIONS", "/api/open", { host, origin: "https://evil.example", "access-control-request-method": "POST", "access-control-request-headers": "content-type", "sec-fetch-site": "cross-site" });
    expectForbidden(preflight, "OPTIONS /api/open");
    expect(preflight.headers["access-control-allow-origin"]).toBeUndefined();
    const read = await send(server.port, "GET", "/api/board", { host, origin: "https://evil.example", "sec-fetch-site": "cross-site" });
    // A cross-site GET is answered but carries no CORS grant, so the page that sent it cannot read it.
    expect(read.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("accepts this UI's same-origin requests on every mutating route", async () => {
    for (const [method, path, body] of mutating()) {
      const answer = await send(server.port, method, path, sameOrigin(), body);
      expect(answer.status, `${method} ${path}: ${answer.text.slice(0, 120)}`).not.toBe(403);
    }
    // 127.0.0.1 is the same server under its other name: Origin follows Host.
    const numeric = `127.0.0.1:${server.port}`;
    const viaIp = await send(server.port, "POST", `/api/issue/${encodeURIComponent(id)}`, { host: numeric, "content-type": "application/json; charset=utf-8", "sec-fetch-site": "same-origin", origin: `http://${numeric}` }, JSON.stringify({ title: "via ip" }));
    expect(viaIp.status).toBe(200);
  });

  it("accepts CLI-style requests (JSON, no Origin, no fetch metadata) on every mutating route", async () => {
    for (const [method, path, body] of mutating()) {
      const answer = await send(server.port, method, path, cli(), body);
      expect(answer.status, `${method} ${path}: ${answer.text.slice(0, 120)}`).not.toBe(403);
    }
    // The real thing, as `tk web` sends it: Bun's fetch against the printed URL.
    const repoint = await fetch(`${server.url}/api/open`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: second }) });
    expect(repoint.status).toBe(200);
    expect(server.status().workspace).toBe(second);
    expect((await server.open(first)).ok).toBe(true);
  });

  it("keeps the ?ws= confirm flow: the page's same-origin POST /api/open switches the workspace", async () => {
    // A link followed from another site gets the confirm page, which changes nothing…
    const page = await send(server.port, "GET", `/list?ws=${encodeURIComponent(second)}`, { host, "sec-fetch-site": "cross-site" });
    expect(page.status).toBe(200);
    expect(page.text).toContain("Switch workspace");
    expect(page.text).toContain(`"content-type":"application/json"`);
    expect(server.status().workspace).toBe(first);
    // …and its button sends exactly this.
    const confirmed = await send(server.port, "POST", "/api/open", sameOrigin(), JSON.stringify({ path: second }));
    expect(confirmed.status).toBe(200);
    expect(server.status().workspace).toBe(second);
    expect((await server.open(first)).ok).toBe(true);
  });

  it("guards /api/stop: refused cross-site and under a foreign Host, accepted from the UI and from the CLI", async () => {
    for (const accepted of [sameOrigin, cli]) {
      let stopped = 0;
      const victim = await startWebServer({ appDist: null, root: second, port: 0, onStopped: () => { stopped++; } });
      const own = `localhost:${victim.port}`;
      try {
        const swap = (headers: Record<string, string>): Record<string, string> =>
          Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, value.replace(String(server.port), String(victim.port))]));
        expectForbidden(await send(victim.port, "POST", "/api/stop", swap(crossSite()), "{}"), "cross-site stop");
        expectForbidden(await send(victim.port, "POST", "/api/stop", swap(rebound()), "{}"), "rebound stop");
        expectForbidden(await send(victim.port, "POST", "/api/stop", { host: own }), "bare POST stop");
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(stopped).toBe(0);
        expect((await fetch(`${victim.url}/api/status`)).status).toBe(200);
        const ack = await send(victim.port, "POST", "/api/stop", swap(accepted()), "{}");
        expect(ack.status).toBe(200);
        for (let i = 0; i < 50 && stopped === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
        expect(stopped).toBe(1);
      } finally {
        await victim.close();
      }
    }
  });
});
