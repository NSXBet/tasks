import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const ident = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_EDITOR: "true" };
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const run = (directory: string, args: readonly string[]): { readonly stdout: string; readonly stderr: string; readonly status: number } => {
  const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...ident } });
  return { stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr), status: result.exitCode };
};
const json = <T>(directory: string, args: readonly string[]): T => { const result = run(directory, [...args, "--json"]); expect(result.status, result.stderr).toBe(0); return JSON.parse(result.stdout) as T; };
const git = (cwd: string, ...args: readonly string[]): string => { const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...ident } }); if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`); return new TextDecoder().decode(result.stdout).trim(); };

/** Repo with a worked task: one commit on tk/<id> (work.txt, or shared.txt when `conflict`), main advanced by `advance` commits (0 = not behind). */
const worked = (conflict = false, advance = 1) => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "tk-sync-")));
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
  for (let n = 0; n < advance; n += 1) {
    writeFileSync(join(repo, conflict ? "shared.txt" : `main${n}.txt`), `main${n}\n`);
    git(repo, "add", conflict ? "shared.txt" : `main${n}.txt`);
    git(repo, "commit", "-q", "-m", `main-advance-${n}`);
  }
  return { repo, id, path };
};
type Report = { ahead: number; behind: number; conflicts: boolean; conflict_files: string[]; in_progress: boolean; worktree: string | null; pinned_base: string; base_tip: string };
const report = (repo: string, id: string) => json<Report>(repo, ["sync", id, "--check"]);
const changeset = (repo: string, id: string) => (json<Array<{ changeset: { base: string; commits: unknown[]; files: Array<{ path: string }> } }>>(repo, ["show", id])[0]!).changeset;

describe("tk sync --check", () => {
  it("reports ahead/behind and a clean update without changing anything", () => {
    const { repo, id, path } = worked(false, 2);
    const before = git(path, "rev-parse", "HEAD");
    const r = report(repo, id);
    expect(r).toMatchObject({ ahead: 1, behind: 2, conflicts: false, conflict_files: [], in_progress: false });
    expect(git(path, "rev-parse", "HEAD")).toBe(before);
    expect(git(path, "status", "--porcelain", "--untracked-files=no")).toBe("");
    expect(run(repo, ["sync", id, "--check"]).stdout).toContain("update is clean");
  });

  it("predicts a conflict and names the files, touching no working tree", () => {
    const { repo, id, path } = worked(true);
    const before = git(path, "rev-parse", "HEAD");
    const r = report(repo, id);
    expect(r).toMatchObject({ behind: 1, conflicts: true, conflict_files: ["shared.txt"] });
    expect(git(path, "rev-parse", "HEAD")).toBe(before);
    expect(git(path, "status", "--porcelain", "--untracked-files=no")).toBe("");
    expect(git(repo, "status", "--porcelain", "--untracked-files=no")).toBe("");
  });

  it("still reports when the worktree is gone, but refuses to update", () => {
    const { repo, id, path } = worked();
    git(repo, "worktree", "remove", "--force", path);
    expect(report(repo, id)).toMatchObject({ behind: 1, worktree: null });
    const updated = run(repo, ["sync", id]);
    expect(updated.status).not.toBe(0);
    expect(updated.stderr + updated.stdout).toContain(`tk work ${id}`);
  });
});

describe("tk sync (update)", () => {
  it("rebases onto the base and re-pins so the changeset is only the task's work; a synced branch then closes by rebase", () => {
    const { repo, id, path } = worked(false, 2);
    const out = json<{ state: string; base: string }>(repo, ["sync", id]);
    expect(out.state).toBe("done");
    expect(git(path, "log", "--format=%s")).toBe("work\nmain-advance-1\nmain-advance-0\ninit");
    expect(report(repo, id)).toMatchObject({ ahead: 1, behind: 0, conflicts: false });
    const cs = changeset(repo, id);
    expect(cs.base).toBe(git(repo, "rev-parse", "main"));
    expect(cs.commits).toHaveLength(1);
    expect(cs.files.map((file) => file.path)).toEqual(["work.txt"]);
    // base branch untouched
    expect(git(repo, "log", "--format=%s", "main")).toBe("main-advance-1\nmain-advance-0\ninit");
    json(repo, ["finish", id, "--session", "s1"]);
    json(repo, ["set-state", id, "approved"]);
    const closed = run(repo, ["close", id]);
    expect(closed.status, closed.stderr).toBe(0);
    expect(closed.stdout).toContain("landed on main (rebase)");
    expect(git(repo, "log", "--format=%s", "main")).toBe("work\nmain-advance-1\nmain-advance-0\ninit");
  });

  it("is a no-op when already up to date", () => {
    const { repo, id } = worked(false, 0);
    expect(json<{ state: string }>(repo, ["sync", id]).state).toBe("current");
  });

  it("refuses a dirty task worktree", () => {
    const { repo, id, path } = worked();
    writeFileSync(join(path, "work.txt"), "dirty\n");
    const out = run(repo, ["sync", id]);
    expect(out.status).not.toBe(0);
    expect(out.stderr + out.stdout).toContain("uncommitted changes");
  });
});

describe("tk sync conflict flow", () => {
  it("leaves a resumable rebase; close and finish refuse until --continue re-pins", () => {
    const { repo, id, path } = worked(true);
    const out = json<{ state: string; conflict_files: string[] }>(repo, ["sync", id]);
    expect(out).toMatchObject({ state: "conflict", conflict_files: ["shared.txt"], conflict_hunks: { "shared.txt": 1 } });
    expect(run(repo, ["sync", id]).stdout).not.toContain("\u2713");
    expect(report(repo, id).in_progress).toBe(true);
    for (const verb of [["close", id], ["finish", id, "--session", "s1"]]) {
      const refused = run(repo, verb);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr + refused.stdout).toContain(`tk sync ${id} --continue`);
      expect(refused.stderr + refused.stdout).toContain("--abort");
    }
    // continue before resolving: refused, naming the file and its hunks
    const early = run(repo, ["sync", id, "--continue"]);
    expect(early.status).not.toBe(0);
    expect(early.stderr + early.stdout).toContain("conflict markers remain in shared.txt (1 hunk)");
    expect(report(repo, id).in_progress).toBe(true);
    writeFileSync(join(path, "shared.txt"), "resolved\n");
    git(path, "add", "shared.txt");
    const done = json<{ state: string }>(repo, ["sync", id, "--continue"]);
    expect(done.state).toBe("done");
    expect(report(repo, id)).toMatchObject({ in_progress: false, behind: 0, ahead: 1 });
    expect(changeset(repo, id).base).toBe(git(repo, "rev-parse", "main"));
    expect(run(repo, ["finish", id, "--session", "s1"]).status).toBe(0);
  });

  it("--continue refuses while a staged file still holds markers or a resolved file has unstaged edits, naming the files", () => {
    const { repo, id, path } = worked(true);
    json(repo, ["sync", id]);
    // staged with the markers still in it: git would go on; tk refuses
    git(path, "add", "shared.txt");
    const marked = run(repo, ["sync", id, "--continue"]);
    expect(marked.status).not.toBe(0);
    expect(marked.stderr + marked.stdout).toContain("conflict markers remain in shared.txt (1 hunk)");
    // resolved and staged, then edited again without staging
    writeFileSync(join(path, "shared.txt"), "resolved\n");
    git(path, "add", "shared.txt");
    writeFileSync(join(path, "shared.txt"), "resolved, then more\n");
    const unstaged = run(repo, ["sync", id, "--continue"]);
    expect(unstaged.status).not.toBe(0);
    expect(unstaged.stderr + unstaged.stdout).toContain("unstaged changes in shared.txt");
    expect(report(repo, id).in_progress).toBe(true);
    git(path, "add", "shared.txt");
    expect(json<{ state: string }>(repo, ["sync", id, "--continue"]).state).toBe("done");
  });

  it("the conflict report lists hunk counts per file", () => {
    const { repo, id } = worked(true);
    const out = run(repo, ["sync", id]);
    expect(out.stdout).toContain("shared.txt (1 hunk)");
  });

  it("--abort restores the branch", () => {
    const { repo, id, path } = worked(true);
    const before = git(path, "rev-parse", "tk/" + id);
    json(repo, ["sync", id]);
    expect(json<{ state: string }>(repo, ["sync", id, "--abort"]).state).toBe("aborted");
    expect(git(path, "rev-parse", "HEAD")).toBe(before);
    expect(report(repo, id).in_progress).toBe(false);
    expect(existsSync(join(path, ".git"))).toBe(true);
  });

  it("--continue with no rebase in progress is refused", () => {
    const { repo, id } = worked();
    expect(run(repo, ["sync", id, "--continue"]).status).not.toBe(0);
  });

  it("a refused close's conflict error points at tk sync", () => {
    const { repo, id } = worked(true);
    json(repo, ["finish", id, "--session", "s1"]);
    json(repo, ["set-state", id, "approved"]);
    const closed = run(repo, ["close", id]);
    expect(closed.status).not.toBe(0);
    expect(closed.stderr + closed.stdout).toContain(`tk sync ${id}`);
  });
});

describe("behind reporting", () => {
  it("tk finish, show and changes say the branch is behind", () => {
    const { repo, id } = worked(false, 2);
    const finished = run(repo, ["finish", id, "--session", "s1"]);
    expect(finished.status, finished.stderr).toBe(0);
    expect(finished.stdout).toContain("behind main by 2 commits");
    expect(finished.stdout.trimEnd().split("\n").at(-1)).toContain("tk review");
    expect(run(repo, ["show", id]).stdout).toContain(`tk sync ${id}`);
    expect(json<{ behind: { behind: number } }>(repo, ["changes", id]).behind.behind).toBe(2);
    json(repo, ["sync", id]);
    expect(run(repo, ["changes", id]).stdout).not.toContain("behind main");
  });
});
