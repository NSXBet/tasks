import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
const tmp = (): string => { const value = realpathSync(mkdtempSync(join(tmpdir(), "tk-cli-qualified-"))); dirs.push(value); return value; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const run = (directory: string, args: readonly string[]) => {
  const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args], { stdout: "pipe", stderr: "pipe" });
  return { stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr), status: result.exitCode };
};
const json = <T>(directory: string, args: readonly string[]): T => { const r = run(directory, [...args, "--json"]); expect(r.status, r.stderr).toBe(0); return JSON.parse(r.stdout) as T; };
const keyOf = (directory: string): string => json<{ workspaces: readonly { key: string; path: string }[] }>(directory, ["workspaces"]).workspaces.find((w) => realpathSync(w.path) === directory)!.key;

describe("qualified ids in the CLI", () => {
  it("runs <key>:<id> against that workspace regardless of cwd; plain ids stay cwd-relative", () => {
    const a = tmp(); const b = tmp(); const elsewhere = tmp();
    json(a, ["init", "--prefix", "aa"]); json(b, ["init", "--prefix", "bb"]);
    const task = json<{ id: string }>(a, ["create", "in alpha"]);
    const key = keyOf(a);
    // From an unrelated cwd and from another workspace.
    for (const cwd of [elsewhere, b]) expect(json<readonly { id: string }[]>(cwd, ["show", `${key}:${task.id}`])[0]!.id).toBe(task.id);
    json(elsewhere, ["note", `${key}:${task.id}`, "from", "afar: see x"]);
    expect(json<readonly { notes: string }[]>(a, ["show", task.id])[0]!.notes).toContain("from afar: see x");
    expect(json<{ status: string }>(b, ["close", `${key}:${task.id}`]).status).toBe("closed");
    // Plain id from the other workspace still means that workspace.
    expect(run(b, ["show", task.id]).status).not.toBe(0);
  });

  it("accepts a unique bare folder-name prefix; unknown full keys are a clear error; mixed workspaces refuse", () => {
    const a = tmp(); const b = tmp();
    json(a, ["init", "--prefix", "aa"]); json(b, ["init", "--prefix", "bb"]);
    const ta = json<{ id: string }>(a, ["create", "x"]); const tb = json<{ id: string }>(b, ["create", "y"]);
    const folder = keyOf(a).replace(/-[0-9a-f]{6}$/, "");
    expect(json<readonly { id: string }[]>(b, ["show", `${folder}:${ta.id}`])[0]!.id).toBe(ta.id);
    const unknown = run(a, ["show", "ghost-abcdef:aa-1"]);
    expect(unknown.status).not.toBe(0);
    expect(unknown.stderr + unknown.stdout).toContain("unknown workspace key");
    const mixed = run(a, ["link", `${keyOf(a)}:${ta.id}`, `${keyOf(b)}:${tb.id}`]);
    expect(mixed.status).not.toBe(0);
    expect(mixed.stderr + mixed.stdout).toContain("span workspaces");
  });

  it("rewrites the id of id-taking commands added later (tk sync) the same way", () => {
    const a = tmp(); const elsewhere = tmp();
    json(a, ["init", "--prefix", "aa"]);
    const task = json<{ id: string }>(a, ["create", "x"]);
    const viaKey = run(elsewhere, ["sync", `${keyOf(a)}:${task.id}`, "--check"]);
    const plain = run(a, ["sync", task.id, "--check"]);
    // Same outcome as the plain id in its own workspace; never a qualified-id parse error.
    expect(viaKey.status).toBe(plain.status);
    expect(viaKey.stderr + viaKey.stdout).not.toContain("unknown workspace key");
    expect(viaKey.stderr + viaKey.stdout).not.toContain("not found");
  });
});
