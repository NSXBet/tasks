import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const executable = join(import.meta.dir, "../src/tk.ts");
const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "tk-ws-")); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const run = (state: string, directory: string, args: readonly string[]) => {
  const r = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, TK_STATE_DIR: state, NO_COLOR: "1" } });
  return { stdout: new TextDecoder().decode(r.stdout), status: r.exitCode };
};

describe("tk workspaces", () => {
  it("lists every workspace tk ran in, with stable keys, and prunes deleted ones", () => {
    const state = tmp(); const a = tmp(); const b = tmp();
    for (const dir of [a, b]) { expect(run(state, dir, ["init", "--prefix", "t"]).status).toBe(0); expect(run(state, dir, ["list"]).status).toBe(0); }
    const first = JSON.parse(run(state, a, ["workspaces", "--json"]).stdout) as { workspaces: { key: string; path: string }[] };
    expect(first.workspaces.map((w) => w.path).sort()).toEqual([a, b].sort());
    run(state, a, ["list"]);
    expect((JSON.parse(run(state, a, ["workspaces", "--json"]).stdout) as typeof first).workspaces.map((w) => w.key).sort()).toEqual(first.workspaces.map((w) => w.key).sort());
    rmSync(join(b, ".tasks"), { recursive: true });
    const pruned = JSON.parse(run(state, a, ["workspaces", "--prune", "--json"]).stdout) as { workspaces: { path: string }[]; pruned: string[] };
    expect(pruned.workspaces.map((w) => w.path)).toEqual([a]);
    expect(pruned.pruned).toHaveLength(1);
  });
});
