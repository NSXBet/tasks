import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const ident = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const run = (directory: string, args: readonly string[]): { readonly stdout: string; readonly stderr: string; readonly status: number } => {
  const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...ident } });
  return { stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr), status: result.exitCode };
};
const json = <T>(directory: string, args: readonly string[]): T => { const result = run(directory, [...args, "--json"]); expect(result.status, result.stderr).toBe(0); return JSON.parse(result.stdout) as T; };
const git = (cwd: string, ...args: readonly string[]): string => { const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...ident } }); if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`); return new TextDecoder().decode(result.stdout).trim(); };

/** Repo with a worked task: one commit on tk/<id> (work.txt, or shared.txt when `conflict`), main advanced by one commit. */
const worked = (conflict = false) => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "tk-closeland-")));
  dirs.push(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "shared.txt"), "one\n");
  git(repo, "add", "shared.txt");
  git(repo, "commit", "-q", "-m", "init");
  json(repo, ["init", "--prefix", "tk"]);
  const { id } = json<{ id: string }>(repo, ["create", "ship the thing"]);
  const { path } = json<{ path: string }>(repo, ["work", id]);
  writeFileSync(join(path, conflict ? "shared.txt" : "work.txt"), "work\n");
  git(path, "add", "-A", "-f", "--", conflict ? "shared.txt" : "work.txt");
  git(path, "commit", "-q", "-m", "work");
  writeFileSync(join(repo, conflict ? "shared.txt" : "main.txt"), "main\n");
  git(repo, "add", conflict ? "shared.txt" : "main.txt");
  git(repo, "commit", "-q", "-m", "main-advance");
  return { repo, id, path };
};
const statusOf = (repo: string, id: string): string => (json<ReadonlyArray<{ status: string }>>(repo, ["show", id])[0]!).status;

describe("tk close lands an approved task", () => {
  it("rebases by default, prunes, and says so on the close line", () => {
    const { repo, id, path } = worked();
    json(repo, ["finish", id, "--session", "s1"]);
    json(repo, ["set-state", id, "approved"]);
    const closed = run(repo, ["close", id]);
    expect(closed.status, closed.stderr).toBe(0);
    expect(closed.stdout).toContain("landed on main (rebase)");
    expect(git(repo, "log", "--format=%s", "main")).toBe("work\nmain-advance\ninit");
    expect(existsSync(path)).toBe(false);
    expect(statusOf(repo, id)).toBe("closed");
  });

  it("--strategy overrides the config for that run", () => {
    const { repo, id } = worked();
    json(repo, ["set-state", id, "approved"]);
    expect(run(repo, ["close", id, "--strategy", "squash"]).status).toBe(0);
    expect(git(repo, "log", "-1", "--format=%s", "main")).toBe(`ship the thing (${id})`);
  });

  it("rejects an unknown --strategy and keeps the task approved", () => {
    const { repo, id } = worked();
    json(repo, ["set-state", id, "approved"]);
    const bad = run(repo, ["close", id, "--strategy", "yolo"]);
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain("invalid --strategy");
    expect(statusOf(repo, id)).toBe("approved");
  });

  it("--no-merge closes without landing", () => {
    const { repo, id } = worked();
    json(repo, ["set-state", id, "approved"]);
    expect(run(repo, ["close", id, "--no-merge"]).status).toBe(0);
    expect(git(repo, "log", "--format=%s", "main")).toBe("main-advance\ninit");
  });

  it("a conflict refuses the close: non-zero exit, files listed, still approved, trees clean", () => {
    const { repo, id, path } = worked(true);
    json(repo, ["set-state", id, "approved"]);
    const refused = run(repo, ["close", id]);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("shared.txt");
    expect(statusOf(repo, id)).toBe("approved");
    expect(git(repo, "status", "--porcelain", "--untracked-files=no")).toBe("");
    expect(git(path, "status", "--porcelain")).toBe("");
    expect(git(repo, "log", "-1", "--format=%s", "main")).toBe("main-advance");
  });
});

describe("tk close on a task that is not approved", () => {
  it("is refused while the branch has unmerged commits, and --force closes it", () => {
    const { repo, id } = worked();
    const refused = run(repo, ["close", id]);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("--force");
    expect(statusOf(repo, id)).not.toBe("closed");
    expect(run(repo, ["close", id, "--force"]).status).toBe(0);
    expect(statusOf(repo, id)).toBe("closed");
    expect(git(repo, "log", "--format=%s", "main")).toBe("main-advance\ninit");
  });
});
