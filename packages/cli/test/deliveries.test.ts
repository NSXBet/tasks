import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
const tmp = (): string => { const value = realpathSync(mkdtempSync(join(tmpdir(), "tk-deliv-"))); dirs.push(value); return value; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
// An isolated registry and daemon socket (see all-projects.test.ts): this spawns a daemon and must leave none behind.
const STATE = realpathSync(mkdtempSync(join(tmpdir(), "tk-st-")));
const RUNTIME = realpathSync(mkdtempSync(join(tmpdir(), "tkr-")));
const HERMETIC = { TK_SESSION: "", TK_HARNESS: "", PI_SESSION_ID: "", CODEX_THREAD_ID: "", CURSOR_AGENT: "", CURSOR_CONVERSATION_ID: "", NO_COLOR: "1", TK_STATE_DIR: STATE, TK_RUNTIME_DIR: RUNTIME } as const;
const run = (directory: string, args: readonly string[]) => {
  const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...HERMETIC } });
  return { stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr), status: result.exitCode };
};
afterAll(() => { run(tmpdir(), ["daemon", "stop"]); rmSync(STATE, { recursive: true, force: true }); rmSync(RUNTIME, { recursive: true, force: true }); });
const json = <T>(directory: string, args: readonly string[]): T => { const r = run(directory, [...args, "--json"]); expect(r.status, r.stderr).toBe(0); return JSON.parse(r.stdout) as T; };

interface Item { project: { key: string; path: string }; seq: number; task: string; kind: string; actor: string; comment?: { body: string; file: string | null } }
interface Listing { session: string; items: readonly Item[]; skipped: readonly unknown[] }

const git = (directory: string, ...args: readonly string[]): void => {
  const r = Bun.spawnSync(["git", "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(r.stderr)}`);
};

/** One initialised git project with a task worked on and finished by `session`. */
function finishedTask(session: string): { root: string; id: string } {
  const root = tmp();
  git(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "base.txt"), "base\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "init");
  json(root, ["init", "--prefix", "dl"]);
  const { id } = json<{ id: string }>(root, ["create", "deliver me"]);
  const worked = json<{ path: string }>(root, ["work", id]);
  writeFileSync(join(worked.path, "a.txt"), "a\n");
  git(worked.path, "add", "a.txt");
  git(worked.path, "commit", "-q", "-m", "the work");
  json(root, ["finish", id, "--session", session]);
  return { root, id };
}

describe("tk deliveries", () => {
  it("requires --session", () => {
    const result = run(tmp(), ["deliveries"]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("--session");
  });

  it("lists a note addressed to the finishing agent once, then nothing after ack; other sessions see nothing", () => {
    const { root, id } = finishedTask("sess-a");
    expect(json<Listing>(root, ["deliveries", "--session", "sess-a"]).items.filter((i) => i.task === id)).toEqual([]);

    // A plain comment is not addressed to the agent; --to-agent addresses it.
    expect(run(root, ["comment", id, "just a remark"]).status).toBe(0);
    expect(run(root, ["comment", id, "--to-agent", "please also update the docs"]).status).toBe(0);

    const first = json<Listing>(root, ["deliveries", "--session", "sess-a"]).items.filter((i) => i.task === id);
    expect(first.map((i) => [i.kind, i.comment?.body])).toEqual([["note", "please also update the docs"]]);
    expect(first[0]!.comment?.file).toBeNull();
    expect(json<Listing>(root, ["deliveries", "--session", "sess-b"]).items.filter((i) => i.task === id)).toEqual([]);

    // Listing is a read until acked.
    expect(json<Listing>(root, ["deliveries", "--session", "sess-a"]).items.filter((i) => i.task === id)).toHaveLength(1);
    const ack = run(root, ["deliveries", "ack", "--session", "sess-a", "--root", root, "--seq", String(first[0]!.seq)]);
    expect(ack.status, ack.stderr).toBe(0);
    expect(json<Listing>(root, ["deliveries", "--session", "sess-a"]).items.filter((i) => i.task === id)).toEqual([]);

    // A verdict is delivered too, as its own kind.
    json(root, ["update", id, "--status", "rejected"]);
    expect(json<Listing>(root, ["deliveries", "--session", "sess-a"]).items.filter((i) => i.task === id).map((i) => i.kind)).toEqual(["rejected"]);
  });

  it("skips registry entries whose folder is gone, without failing", () => {
    const { root, id } = finishedTask("sess-c");
    // A registry entry whose folder (and .tasks/) no longer exists.
    const gone = join(tmp(), "vanished");
    const registryFile = join(STATE, "workspaces.json");
    const registry = JSON.parse(readFileSync(registryFile, "utf8")) as { workspaces: unknown[] };
    registry.workspaces.push({ key: "vanished-abc123", path: gone, lastSeen: new Date().toISOString() });
    writeFileSync(registryFile, JSON.stringify(registry));
    run(root, ["comment", id, "--to-agent", "still reachable"]);
    const listing = json<Listing>(root, ["deliveries", "--session", "sess-c"]);
    expect(listing.items.filter((i) => i.task === id).map((i) => i.kind)).toEqual(["note"]);
    expect(listing.skipped).toEqual([]);
  });

  it("--wait returns at once when something is pending", () => {
    const { root, id } = finishedTask("sess-d");
    run(root, ["comment", id, "--to-agent", "ping"]);
    const started = Date.now();
    const listing = json<Listing>(root, ["deliveries", "--session", "sess-d", "--wait", "20"]);
    expect(listing.items.some((i) => i.task === id)).toBe(true);
    expect(Date.now() - started).toBeLessThan(15_000);
  });
});

describe("tk plugin install claude", () => {
  it("prints the two claude commands when --yes is not given", () => {
    const result = json<{ installed: boolean; source: string; commands: readonly string[] }>(tmp(), ["plugin", "install", "claude", "--source", "gastownhall/tasks"]);
    expect(result.installed).toBe(false);
    expect(result.commands).toEqual(["claude plugin marketplace add gastownhall/tasks", "claude plugin install tk@tk"]);
  });

  it("defaults the source to this checkout and rejects other targets", () => {
    const result = json<{ source: string }>(tmp(), ["plugin", "install", "claude"]);
    expect(result.source).toBe(realpathSync(join(import.meta.dir, "../../..")));
    expect(run(tmp(), ["plugin", "install", "cursor"]).status).not.toBe(0);
  });

  it("with --yes runs both commands through claude on PATH", () => {
    const bin = tmp();
    const log = join(bin, "calls.log");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "claude"), `#!/bin/sh\necho "$@" >> "${log}"\n`, { mode: 0o755 });
    const result = Bun.spawnSync([process.execPath, executable, "plugin", "install", "claude", "--source", "/x/tasks", "--yes", "--json"], { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...HERMETIC, PATH: `${bin}:${process.env["PATH"]}` } });
    expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
    expect(JSON.parse(new TextDecoder().decode(result.stdout)).installed).toBe(true);
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["plugin marketplace add /x/tasks", "plugin install tk@tk"]);
  });
});
