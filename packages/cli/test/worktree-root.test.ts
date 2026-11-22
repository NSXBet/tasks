import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
const scratch = (): string => { const value = realpathSync(mkdtempSync(join(tmpdir(), "tk-wtroot-"))); dirs.push(value); return value; };
afterEach(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); dirs.length = 0; });

const HERMETIC_ENV = { TK_SESSION: "", TK_HARNESS: "", PI_SESSION_ID: "", CODEX_THREAD_ID: "", CURSOR_AGENT: "", CURSOR_CONVERSATION_ID: "" } as const;
/** Run tk with `cwd` as the process cwd (no -C), or with -C when `dash` is set. */
function tk(cwd: string, args: readonly string[], dash?: string): { stdout: string; stderr: string; status: number } {
  const argv = [process.execPath, executable, ...(dash === undefined ? [] : ["-C", dash]), ...args];
  const result = Bun.spawnSync(argv, { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...HERMETIC_ENV } });
  return { stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr), status: result.exitCode };
}
function json<T>(cwd: string, args: readonly string[], dash?: string): T {
  const result = tk(cwd, [...args, "--json"], dash);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as T;
}
function git(directory: string, ...args: readonly string[]): void {
  const result = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@e", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`);
}

/** Repo with the tracked .tasks/config.json committed (as in real projects), one issue, worked into a worktree. */
function fixture(): { repo: string; worktree: string; id: string } {
  const repo = scratch();
  git(repo, "init", "-q", "-b", "main");
  json(repo, ["init", "--prefix", "tk"], repo);
  writeFileSync(join(repo, ".gitignore"), ".worktrees/\n.tasks/*\n!.tasks/config.json\n");
  git(repo, "add", ".gitignore", ".tasks/config.json");
  git(repo, "commit", "-qm", "init");
  const issue = json<{ id: string }>(repo, ["create", "root probe"], repo);
  const worked = json<{ path: string }>(repo, ["work", issue.id], repo);
  expect(existsSync(join(worked.path, ".tasks", "config.json"))).toBe(true);
  writeFileSync(join(worked.path, "a.txt"), "a\n");
  git(worked.path, "add", "a.txt");
  git(worked.path, "commit", "-qm", "work");
  return { repo, worktree: worked.path, id: issue.id };
}

describe("workspace discovery from a task worktree (tasks-flmv)", () => {
  it("note, attach, show, comment and finish run against the primary store", () => {
    const { repo, worktree, id } = fixture();
    expect(tk(worktree, ["note", id, "from the worktree"]).status).toBe(0);
    const evidence = join(worktree, "proof.txt");
    writeFileSync(evidence, "proof\n");
    const attach = tk(worktree, ["attach", id, "--evidence", evidence]);
    expect(attach.status, attach.stderr).toBe(0);
    expect(tk(worktree, ["comment", id, "a comment"]).status).toBe(0);
    const show = json<readonly Record<string, unknown>[]>(worktree, ["show", id])[0]!;
    expect(show["id"]).toBe(id);
    const finished = tk(worktree, ["finish", id, "--session", "s1", "--json"]);
    expect(finished.status, finished.stderr).toBe(0);
    // The primary sees every write, and the worktree grew no database of its own.
    const fromPrimary = json<readonly Record<string, unknown>[]>(repo, ["show", id])[0]!;
    expect(fromPrimary["status"]).toBe("ready-to-review");
    expect(JSON.stringify(fromPrimary)).toContain("from the worktree");
    expect(JSON.stringify(fromPrimary)).toContain("proof.txt");
    expect(existsSync(join(worktree, ".tasks", "tasks.db"))).toBe(false);
  });

  it("-C still addresses the primary and the worktree explicitly", () => {
    const { repo, worktree, id } = fixture();
    expect(json<readonly Record<string, unknown>[]>(repo, ["show", id], repo)[0]!["id"]).toBe(id);
    expect(json<readonly Record<string, unknown>[]>(repo, ["show", id], worktree)[0]!["id"]).toBe(id);
    expect(tk(repo, ["note", id, "via -C"], worktree).status).toBe(0);
  });

  it("registers the primary root, not the worktree", () => {
    const { repo, worktree, id } = fixture();
    const state = scratch();
    const result = Bun.spawnSync([process.execPath, executable, "show", id], { cwd: worktree, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...HERMETIC_ENV, TK_STATE_DIR: state } });
    expect(result.exitCode).toBe(0);
    const registry = readFileSync(join(state, "workspaces.json"), "utf8");
    expect(registry).toContain(repo);
    expect(registry).not.toContain(".worktrees");
  });

  it("a non-worktree repo with its own .tasks is untouched", () => {
    const other = scratch();
    git(other, "init", "-q", "-b", "main");
    mkdirSync(join(other, "sub"));
    json(other, ["init", "--prefix", "ot"], other);
    const issue = json<{ id: string }>(other, ["create", "x"], other);
    expect(json<readonly Record<string, unknown>[]>(join(other, "sub"), ["show", issue.id])[0]!["id"]).toBe(issue.id);
  });
});
