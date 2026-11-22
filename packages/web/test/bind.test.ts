import { PROTOCOL_VERSION } from "@tasks/rpc";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readRuntimeRegistry } from "@tasks/surface";
import { guardRequest, hostAllowlist, loopbackOnly } from "../src/guard";
import { startWebServer, type WebServer } from "../src/server";

/**
 * tasks-fug7: tk web listens on 127.0.0.1 unless `--host` says otherwise.
 * Before, it listened on every interface, so a LAN peer that sent
 * `Host: localhost` passed the request guard and could read and change the
 * workspace. Requests go over raw HTTP so the connect address and the Host
 * header are each exactly what the test says. Ephemeral ports only.
 */
const tkBin = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
const servers: WebServer[] = [];
const workspace = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tk-web-bind-")));
  mkdirSync(join(dir, ".beads"), { recursive: true });
  dirs.push(dir);
  const result = Bun.spawnSync([process.execPath, tkBin, "-C", dir, "init", "--json"], { stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
  return dir;
};
const start = async (options: Parameters<typeof startWebServer>[0]): Promise<WebServer> => { const server = await startWebServer(options); servers.push(server); return server; };
afterEach(async () => {
  while (servers.length) await servers.pop()!.close().catch(() => {});
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** A non-loopback IPv4 address of this machine — what a LAN peer would dial. Undefined on a host with loopback only. */
const lanAddress = (): string | undefined =>
  Object.values(networkInterfaces()).flatMap((list) => list ?? []).find((entry) => entry.family === "IPv4" && !entry.internal)?.address;
const lan = lanAddress();

type Answer = { readonly status: number; readonly text: string } | { readonly refused: string };
/** One request to `address:port` with exactly this Host header; a failed connect resolves to its error code. */
const send = (address: string, port: number, hostHeader: string, method = "GET", path = "/api/status", body?: string): Promise<Answer> =>
  new Promise((resolve) => {
    const headers: Record<string, string> = { host: hostHeader, ...(body === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }) };
    const req = httpRequest({ host: address, port, method, path, headers, timeout: 3000 }, (res) => {
      let text = "";
      res.on("data", (chunk: Buffer) => { text += chunk.toString(); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    req.on("error", (error: NodeJS.ErrnoException) => resolve({ refused: error.code ?? error.message }));
    if (body !== undefined) req.write(body);
    req.end();
  });
const request = (url: string, name: string, headers: Record<string, string> = {}): Request => new Request(url, { headers: { host: name, ...headers } });

describe("default bind: 127.0.0.1 only", () => {
  it("serves loopback and records the bind in status and the registry row", async () => {
    const root = workspace();
    const server = await start({ root, port: 0 });
    expect(server.host).toBe("127.0.0.1");
    expect(server.url).toBe(`http://localhost:${server.port}`);
    expect(await send("127.0.0.1", server.port, `localhost:${server.port}`)).toMatchObject({ status: 200 });
    expect(server.status()).toMatchObject({ host: "127.0.0.1", url: `http://localhost:${server.port}` });
    const row = (await readRuntimeRegistry(join(root, ".tasks"))).find((entry) => entry.kind === "web");
    expect(row).toMatchObject({ host: "127.0.0.1", port: server.port, url: `http://localhost:${server.port}` });
    // The URL tk prints still works for clients that resolve `localhost` to both loopbacks.
    expect((await fetch(`${server.url}/api/status`)).status).toBe(200);
  });

  it.skipIf(lan === undefined)("refuses the connection on the machine's LAN address, whatever Host is sent", async () => {
    const root = workspace();
    const server = await start({ root, port: 0 });
    // The exploit: dial the LAN address, claim to be localhost. There is no listener to answer.
    expect(await send(lan!, server.port, `localhost:${server.port}`)).toEqual({ refused: "ECONNREFUSED" });
    expect(await send(lan!, server.port, `localhost:${server.port}`, "POST", "/api/rpc", JSON.stringify({ v: PROTOCOL_VERSION, method: "issue.create", params: { title: "from the LAN" } }))).toEqual({ refused: "ECONNREFUSED" });
    expect(await send(lan!, server.port, `${lan}:${server.port}`)).toEqual({ refused: "ECONNREFUSED" });
  });

  it("does not listen on IPv6 loopback", async () => {
    const server = await start({ root: workspace(), port: 0 });
    const answer = await send("::1", server.port, `[::1]:${server.port}`);
    expect("refused" in answer, JSON.stringify(answer)).toBe(true);
  });
});

describe.skipIf(lan === undefined)("--host: opt-in LAN access", () => {
  it("a specific address is served under that name, and no foreign name", async () => {
    const root = workspace();
    const server = await start({ root, port: 0, host: lan! });
    expect(server.host).toBe(lan!);
    expect(server.url).toBe(`http://${lan}:${server.port}`);
    expect(await send(lan!, server.port, `${lan}:${server.port}`)).toMatchObject({ status: 200 });
    // DNS rebinding still fails: the attacker's name is not the bound address.
    expect(await send(lan!, server.port, `evil.example:${server.port}`)).toMatchObject({ status: 403 });
    expect(await send(lan!, server.port, `${lan}:${server.port + 1}`)).toMatchObject({ status: 403 });
    // Bound to the LAN address alone: loopback has no listener.
    expect(await send("127.0.0.1", server.port, `localhost:${server.port}`)).toEqual({ refused: "ECONNREFUSED" });
    const row = (await readRuntimeRegistry(join(root, ".tasks"))).find((entry) => entry.kind === "web");
    expect(row).toMatchObject({ host: lan!, url: `http://${lan}:${server.port}` });
    // A state change from that origin passes the same-origin rules.
    const created = await send(lan!, server.port, `${lan}:${server.port}`, "POST", "/api/rpc", JSON.stringify({ v: PROTOCOL_VERSION, method: "issue.create", params: { title: "via --host" } }));
    expect(created).toMatchObject({ status: 200 });
  });

  it("0.0.0.0 serves loopback and the machine's own addresses, and still no foreign name", async () => {
    const server = await start({ root: workspace(), port: 0, host: "0.0.0.0" });
    expect(server.url).toBe(`http://localhost:${server.port}`);
    expect(await send("127.0.0.1", server.port, `localhost:${server.port}`)).toMatchObject({ status: 200 });
    expect(await send(lan!, server.port, `${lan}:${server.port}`)).toMatchObject({ status: 200 });
    expect(await send(lan!, server.port, `evil.example:${server.port}`)).toMatchObject({ status: 403 });
    expect(await send(lan!, server.port, `10.255.255.254:${server.port}`)).toMatchObject({ status: 403 });
  });
});

describe("bind errors", () => {
  it("an address this machine does not have is reported as such, not as a busy port", async () => {
    // TEST-NET-1 (RFC 5737): never assigned to a real interface.
    await expect(startWebServer({ appDist: null, root: workspace(), port: 0, host: "192.0.2.1" })).rejects.toThrow(/cannot listen on 192\.0\.2\.1/);
  });
});

describe("hostAllowlist", () => {
  const port = 4321;
  const ok = (allow: ReturnType<typeof hostAllowlist>, name: string): boolean => guardRequest(request(`http://x/api/status`, name), port, allow) === null;

  it("loopback names pass by default; nothing else does", () => {
    for (const name of ["localhost", "localhost:4321", "127.0.0.1:4321", "[::1]:4321", "LOCALHOST:4321"]) expect(ok(loopbackOnly, name), name).toBe(true);
    for (const name of ["192.168.1.20:4321", "evil.example", "localhost:9", "localhost.evil.example:4321", "", "0.0.0.0:4321"]) expect(ok(loopbackOnly, name), name).toBe(false);
    expect(ok(hostAllowlist("127.0.0.1"), "192.168.1.20:4321")).toBe(false);
  });

  it("a specific bind adds exactly that name", () => {
    const allow = hostAllowlist("192.168.1.20");
    expect(ok(allow, "192.168.1.20:4321")).toBe(true);
    expect(ok(allow, "192.168.1.20")).toBe(true);
    expect(ok(allow, "localhost:4321")).toBe(true);
    expect(ok(allow, "192.168.1.21:4321")).toBe(false);
    expect(ok(allow, "192.168.1.20:9")).toBe(false);
    expect(ok(hostAllowlist("box.lan"), "box.lan:4321")).toBe(true);
    expect(ok(hostAllowlist("box.lan"), "other.lan:4321")).toBe(false);
    expect(ok(hostAllowlist("fd00::5"), "[fd00::5]:4321")).toBe(true);
    expect(ok(hostAllowlist("fd00::5"), "[fd00::6]:4321")).toBe(false);
  });

  it("a wildcard bind adds this machine's interface addresses, never the wildcard or a stranger", () => {
    const allow = hostAllowlist("0.0.0.0");
    if (lan !== undefined) expect(ok(allow, `${lan}:4321`)).toBe(true);
    expect(ok(allow, "0.0.0.0:4321")).toBe(false);
    expect(ok(allow, "evil.example:4321")).toBe(false);
    expect(ok(allow, "203.0.113.9:4321")).toBe(false);
  });

  it("the refusal names the URL to open and keeps the state-change rules for an allowed host", async () => {
    const allow = hostAllowlist("192.168.1.20");
    const refused = guardRequest(request("http://x/", "evil.example"), port, allow, "http://192.168.1.20:4321");
    expect(refused?.status).toBe(403);
    expect(((await refused!.json()) as { error: { message: string } }).error.message).toContain("open it as http://192.168.1.20:4321");
    const post = (headers: Record<string, string>): Response | null =>
      guardRequest(new Request("http://x/api/rpc", { method: "POST", body: "{}", headers: { host: "192.168.1.20:4321", ...headers } }), port, allow);
    expect(post({ "content-type": "application/json", origin: "http://192.168.1.20:4321", "sec-fetch-site": "same-origin" })).toBeNull();
    expect(post({ "content-type": "application/json", origin: "http://evil.example" })?.status).toBe(403);
    expect(post({ "content-type": "text/plain" })?.status).toBe(403);
  });
});
