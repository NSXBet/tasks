import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isUnderTempDir, listWorkspaces, pruneWorkspaces, recordWorkspace, registryPath, workspaceKey } from "../src/registry";

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "tk-registry-")); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const workspace = (name: string): string => { const root = join(tmp(), name); mkdirSync(join(root, ".tasks"), { recursive: true }); return root; };

describe("workspace registry", () => {
  it("builds stable keys: folder name plus 6 hex of the path hash", () => {
    expect(workspaceKey("/a/proj")).toMatch(/^proj-[0-9a-f]{6}$/);
    expect(workspaceKey("/a/proj")).toBe(workspaceKey("/a/proj"));
    expect(workspaceKey("/a/proj")).not.toBe(workspaceKey("/b/proj"));
  });

  it("honours TK_STATE_DIR, then XDG_STATE_HOME", () => {
    expect(registryPath({ TK_STATE_DIR: "/s" })).toBe("/s/workspaces.json");
    expect(registryPath({ XDG_STATE_HOME: "/x" })).toBe("/x/tk/workspaces.json");
  });

  it("lists two recorded workspaces, de-duplicates re-records, keeps keys stable", async () => {
    const env = { TK_STATE_DIR: tmp() };
    const a = workspace("alpha"); const b = workspace("beta");
    expect(await recordWorkspace(a, env, new Date("2026-01-01T00:00:00Z"))).toBe(true);
    await recordWorkspace(b, env, new Date("2026-01-02T00:00:00Z"));
    const first = await listWorkspaces(env);
    await recordWorkspace(a, env, new Date("2026-01-03T00:00:00Z"));
    const second = await listWorkspaces(env);
    expect(second.map((w) => w.path)).toEqual([a, b]);
    expect(second.find((w) => w.path === a)!.key).toBe(first.find((w) => w.path === a)!.key);
    expect(second).toHaveLength(2);
  });

  it("prunes entries whose .tasks/ is gone", async () => {
    const env = { TK_STATE_DIR: tmp() };
    const a = workspace("alpha"); const b = workspace("beta");
    await recordWorkspace(a, env); await recordWorkspace(b, env);
    rmSync(join(b, ".tasks"), { recursive: true });
    const removed = await pruneWorkspaces(env);
    expect(removed.map((w) => w.path)).toEqual([b]);
    expect((await listWorkspaces(env)).map((w) => w.path)).toEqual([a]);
  });

  it("survives many concurrent writers without losing entries or leaving temp files", async () => {
    const env = { TK_STATE_DIR: tmp() };
    const roots = Array.from({ length: 12 }, (_, i) => workspace(`w${i}`));
    await Promise.all(roots.map((r) => recordWorkspace(r, env)));
    expect(await listWorkspaces(env)).toHaveLength(12);
    expect(readdirSync(env.TK_STATE_DIR)).toEqual(["workspaces.json"]);
  });

  it("never throws when the registry cannot be written, and reads corrupt files as empty", async () => {
    const dir = tmp();
    const file = join(dir, "f"); await Bun.write(file, "x");
    expect(await recordWorkspace("/x", { TK_STATE_DIR: join(file, "sub") })).toBe(false);
    const bad = tmp();
    await Bun.write(join(bad, "workspaces.json"), "{not json");
    expect(await listWorkspaces({ TK_STATE_DIR: bad })).toEqual([]);
    expect(await recordWorkspace("/x", { TK_STATE_DIR: bad })).toBe(true);
  });

  it("skips temp-dir roots unless TK_STATE_DIR is explicit, resolving /var vs /private/var", async () => {
    const state = tmp();
    const root = workspace("scratch");
    const implicit = { XDG_STATE_HOME: state };
    expect(isUnderTempDir(root)).toBe(true);
    expect(isUnderTempDir(realpathSync(root))).toBe(true);
    expect(isUnderTempDir(join(process.env["HOME"] ?? "/nonexistent-home", "project"))).toBe(false);
    expect(await recordWorkspace(root, implicit)).toBe(false);
    expect(await listWorkspaces(implicit)).toEqual([]);
    expect(await recordWorkspace(realpathSync(root), implicit)).toBe(false);
    expect(await recordWorkspace(root, { TK_STATE_DIR: state })).toBe(true);
  });

  it("records the primary workspace root for a linked git worktree, not the worktree", async () => {
    const env = { TK_STATE_DIR: tmp() };
    const primary = workspace("primary");
    const git = (cwd: string, ...args: string[]) => {
      const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@e", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
      if (r.exitCode !== 0) throw new Error(new TextDecoder().decode(r.stderr));
    };
    git(primary, "init", "-q");
    writeFileSync(join(primary, "f"), "x");
    git(primary, "add", "f");
    git(primary, "commit", "-qm", "init");
    const worktree = join(tmp(), "wt");
    git(primary, "worktree", "add", "-q", "-b", "wt-branch", worktree);
    mkdirSync(join(worktree, ".tasks"), { recursive: true }); // tracked stub, as in real task worktrees
    expect(await recordWorkspace(worktree, env)).toBe(true);
    expect((await listWorkspaces(env)).map((w) => w.path)).toEqual([realpathSync(primary)]);
  });
});
