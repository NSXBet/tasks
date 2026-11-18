import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { heartbeatRuntime, isLoopbackHost, normalizeWebHost, registerRuntime, readRuntimeRegistry, resolveWebBase, resolveWebHost, unregisterRuntime, WEB_DEFAULT_HOST, WEB_DEFAULT_PORT, WEB_RUNTIME_ID, webBindWarning, webProbeUrl, webUrl, type WatchRuntimeRow } from "../src/runtime";

const tasksDirs: string[] = [];
const tasksDir = (): string => {
  const value = mkdtempSync(join(tmpdir(), "tk-runtime-"));
  tasksDirs.push(value);
  return value;
};
afterEach(() => { while (tasksDirs.length) rmSync(tasksDirs.pop()!, { recursive: true, force: true }); });

describe("runtime registry", () => {
  // A 250ms heartbeat writing from a pre-registration snapshot used to erase
  // the just-registered web row, leaving `tk web stop`/`port` blind to a live
  // server. All mutators run in the daemon's process, so the per-process
  // mutation lock must keep every row through interleaved heartbeats.
  it("keeps concurrently registered rows across interleaved heartbeats", async () => {
    const dir = tasksDir();
    const watch: WatchRuntimeRow = { id: "watch-1", kind: "watch", label: null, pid: 1, startedAt: "t0", heartbeatAt: "t0", subscriptions: ["interval=250"] };
    const second: WatchRuntimeRow = { id: "watch-2", kind: "watch", label: "review", pid: 1, startedAt: "t0", heartbeatAt: "t0", subscriptions: [] };
    await registerRuntime(dir, watch);
    await registerRuntime(dir, second);
    const web = { id: WEB_RUNTIME_ID, kind: "web" as const, pid: 1, port: 21579, url: "http://localhost:21579", workspace: dir, startedAt: "t1" };

    await Promise.all([
      registerRuntime(dir, web),
      ...Array.from({ length: 25 }, (_, index) => heartbeatRuntime(dir, watch.id, new Date(1700000000000 + index * 250))),
    ]);
    await unregisterRuntime(dir, "watch-1");
    await heartbeatRuntime(dir, "watch-1", new Date()); // no-op on the removed row

    const rows = await readRuntimeRegistry(dir);
    expect(rows.map((row) => row.id).sort()).toEqual(["watch-2", "web"]);
    expect(readFileSync(join(dir, "runtime.json"), "utf8")).not.toMatch(/\.tmp/); // atomic rename, no temp litter
  });
});

describe("resolveWebBase", () => {
  const fallback = `http://localhost:${WEB_DEFAULT_PORT}`;
  const webRow = (dir: string, url: string) => ({ id: WEB_RUNTIME_ID, kind: "web" as const, pid: 1, port: 5999, url, workspace: dir, startedAt: "t0" });

  it("falls back to the default port on an empty registry", async () => {
    expect(await resolveWebBase(tasksDir())).toBe(fallback);
  });

  it("returns the registered web url with trailing slashes stripped", async () => {
    const dir = tasksDir();
    await registerRuntime(dir, webRow(dir, "http://127.0.0.1:5999/"));
    expect(await resolveWebBase(dir)).toBe("http://127.0.0.1:5999");
  });

  it.each(["javascript:alert(1)", "not a url"])("rejects a non-http(s) or unparsable url (%s)", async (url) => {
    const dir = tasksDir();
    await registerRuntime(dir, webRow(dir, url));
    expect(await resolveWebBase(dir)).toBe(fallback);
  });

  it("falls back without throwing on a malformed runtime.json", async () => {
    const dir = tasksDir();
    writeFileSync(join(dir, "runtime.json"), "{");
    expect(await resolveWebBase(dir)).toBe(fallback);
  });

  it("falls back when only watch rows are registered", async () => {
    const dir = tasksDir();
    await registerRuntime(dir, { id: "watch-1", kind: "watch", label: null, pid: 1, startedAt: "t0", heartbeatAt: "t0", subscriptions: [] });
    expect(await resolveWebBase(dir)).toBe(fallback);
  });
});

describe("tk web bind address (tasks-fug7)", () => {
  it("defaults to IPv4 loopback", () => {
    expect(WEB_DEFAULT_HOST).toBe("127.0.0.1");
    expect(resolveWebHost(undefined, undefined, undefined)).toEqual({ host: "127.0.0.1", ignored: [] });
  });

  it("--host beats TK_WEB_HOST beats config webHost; unusable values are skipped and reported", () => {
    expect(resolveWebHost("192.168.1.20", "10.0.0.1", "0.0.0.0").host).toBe("192.168.1.20");
    expect(resolveWebHost(undefined, "10.0.0.1", "0.0.0.0").host).toBe("10.0.0.1");
    expect(resolveWebHost(undefined, undefined, "0.0.0.0")).toEqual({ host: "0.0.0.0", ignored: [] });
    expect(resolveWebHost("not a host", "", "http://x")).toEqual({ host: "127.0.0.1", ignored: ["not a host", "", "http://x"] });
    expect(resolveWebHost("bad/host", "10.0.0.1", undefined)).toEqual({ host: "10.0.0.1", ignored: ["bad/host"] });
  });

  it("normalizes what the user wrote: case, brackets, and localhost as 127.0.0.1", () => {
    expect(normalizeWebHost("localhost")).toBe("127.0.0.1");
    expect(normalizeWebHost(" LocalHost ")).toBe("127.0.0.1");
    expect(normalizeWebHost("[::1]")).toBe("::1");
    expect(normalizeWebHost("::")).toBe("::");
    expect(normalizeWebHost("Box.LAN")).toBe("box.lan");
    for (const bad of ["", "a b", "host:8080", "http://host", "-x", "host/", "[::1"]) expect(normalizeWebHost(bad), bad).toBeNull();
  });

  it("prints localhost for the default and wildcard binds, the address itself otherwise", () => {
    expect(webUrl("127.0.0.1", 21579)).toBe("http://localhost:21579");
    expect(webUrl("0.0.0.0", 21579)).toBe("http://localhost:21579");
    expect(webUrl("::", 21579)).toBe("http://localhost:21579");
    expect(webUrl("192.168.1.20", 8080)).toBe("http://192.168.1.20:8080");
    expect(webUrl("::1", 8080)).toBe("http://[::1]:8080");
    expect(webUrl("box.lan", 8080)).toBe("http://box.lan:8080");
  });

  it("probes an IP literal on this machine, never a name", () => {
    expect(webProbeUrl("127.0.0.1", 21579)).toBe("http://127.0.0.1:21579");
    expect(webProbeUrl("0.0.0.0", 21579)).toBe("http://127.0.0.1:21579");
    expect(webProbeUrl("::", 21579)).toBe("http://[::1]:21579");
    expect(webProbeUrl("192.168.1.20", 8080)).toBe("http://192.168.1.20:8080");
  });

  it("warns in one line for any bind that leaves this machine, and only then", () => {
    for (const host of ["127.0.0.1", "127.0.0.2", "::1"]) { expect(isLoopbackHost(host)).toBe(true); expect(webBindWarning(host, 21579)).toBeNull(); }
    for (const host of ["0.0.0.0", "::", "192.168.1.20", "box.lan"]) {
      expect(isLoopbackHost(host)).toBe(false);
      const warning = webBindWarning(host, 21579)!;
      expect(warning).toContain(host);
      expect(warning).toContain("no login");
      expect(warning.split("\n")).toHaveLength(1);
    }
  });
});
