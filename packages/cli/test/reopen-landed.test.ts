import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

type Shown = { status: string; branch: string | null; notes: string | null; metadata: Record<string, any>; changeset?: { base: string; commits: ReadonlyArray<{ subject: string }>; files: ReadonlyArray<{ path: string }> } };
const show = (repo: string, id: string): Shown => json<Shown[]>(repo, ["show", id])[0]!;
const commitIn = (path: string, file: string, message: string): void => { writeFileSync(join(path, file), `${message}\n`); git(path, "add", "-A", "-f", "--", file); git(path, "commit", "-q", "-m", message); };

/** Repo with a task worked on tk/<id> (one commit, round1.txt); main is untouched since. */
const worked = () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "tk-reopen-")));
  dirs.push(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "shared.txt"), "one\n");
  git(repo, "add", "shared.txt");
  git(repo, "commit", "-q", "-m", "init");
  json(repo, ["init", "--prefix", "tk"]);
  const { id } = json<{ id: string }>(repo, ["create", "ship the thing"]);
  const { path } = json<{ path: string }>(repo, ["work", id]);
  commitIn(path, "round1.txt", "round-one");
  return { repo, id, path };
};
const landedByClose = () => {
  const task = worked();
  json(task.repo, ["finish", task.id, "--session", "s1"]);
  json(task.repo, ["set-state", task.id, "approved"]);
  expect(run(task.repo, ["close", task.id]).status).toBe(0);
  return task;
};
const setReopenMode = (repo: string, mode: string): void => {
  const file = join(repo, ".tasks", "config.json");
  const config = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...config, reopen: { mode } }));
};

describe("tk reopen after a landed close (D16)", () => {
  it("starts a fresh round: the next tk work branches from the current base and the changeset shows only the new round", () => {
    const { repo, id } = landedByClose();
    commitIn(repo, "other.txt", "main-moves");
    const tip = git(repo, "rev-parse", "main");
    expect(run(repo, ["reopen", id]).status).toBe(0);
    const reopened = show(repo, id);
    expect(reopened.status).toBe("open");
    expect(reopened.branch).toBeNull();
    expect(reopened.metadata["landed"]).toBeUndefined();
    expect(reopened.metadata["changeset"]).toBeUndefined();

    const { path, base } = json<{ path: string; base: string }>(repo, ["work", id]);
    expect(base).toBe(tip);
    expect(git(path, "rev-parse", "HEAD")).toBe(tip);
    commitIn(path, "round2.txt", "round-two");
    const second = show(repo, id);
    expect(second.changeset?.base).toBe(tip);
    expect(second.changeset?.commits.map((commit) => commit.subject)).toEqual(["round-two"]);
    expect(second.changeset?.files.map((file) => file.path)).toEqual(["round2.txt"]);
  });

  it("keeps the earlier round as history and shows it", () => {
    const { repo, id } = landedByClose();
    const before = show(repo, id);
    const landedCommit = before.metadata["landed"].commit as string;
    const frozenBase = before.metadata["changeset"].base as string;
    expect(run(repo, ["reopen", id]).status).toBe(0);
    const rounds = show(repo, id).metadata["rounds"] as Array<Record<string, any>>;
    expect(rounds).toHaveLength(1);
    expect(rounds[0]!["round"]).toBe(1);
    expect(rounds[0]!["landed"].commit).toBe(landedCommit);
    expect(rounds[0]!["base"]).toBe(frozenBase);
    expect(rounds[0]!["changeset"].head).toBeDefined();
    const human = run(repo, ["show", id]);
    expect(human.stdout).toContain("EARLIER ROUNDS (1)");
    expect(human.stdout).toContain(landedCommit.slice(0, 7));
    // second landing then reopen: rounds accumulate
    const { path } = json<{ path: string }>(repo, ["work", id]);
    commitIn(path, "round2.txt", "round-two");
    json(repo, ["finish", id, "--session", "s2"]);
    json(repo, ["set-state", id, "approved"]);
    expect(run(repo, ["close", id]).status).toBe(0);
    expect(run(repo, ["reopen", id]).status).toBe(0);
    expect((show(repo, id).metadata["rounds"] as unknown[]).length).toBe(2);
  });

  it("refuse mode declines and points to a follow-up task; the task stays closed", () => {
    const { repo, id } = landedByClose();
    setReopenMode(repo, "refuse");
    const refused = run(repo, ["reopen", id]);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("follow-up");
    expect(show(repo, id).status).toBe("closed");
    expect(show(repo, id).metadata["rounds"]).toBeUndefined();
  });

  it("a never-landed task reopens exactly as before, in either mode", () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "tk-reopen-")));
    dirs.push(repo);
    git(repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "a\n");
    git(repo, "add", "a.txt");
    git(repo, "commit", "-q", "-m", "init");
    json(repo, ["init", "--prefix", "tk"]);
    setReopenMode(repo, "refuse");
    const { id } = json<{ id: string }>(repo, ["create", "plain"]);
    expect(run(repo, ["close", id]).status).toBe(0);
    expect(run(repo, ["reopen", id]).status).toBe(0);
    const reopened = show(repo, id);
    expect(reopened.status).toBe("open");
    expect(reopened.metadata["rounds"]).toBeUndefined();
  });
});

describe("a tk/<id> branch merged by hand (D17)", () => {
  it("is noticed once: warning, note and landedOutside on the task", () => {
    const { repo, id } = worked();
    git(repo, "merge", "--no-ff", "-q", "-m", "manual merge", `tk/${id}`);
    const first = run(repo, ["show", id]);
    expect(first.stderr).toContain("outside tk close");
    const recorded = show(repo, id);
    expect(recorded.metadata["landedOutside"].baseBranch).toBe("main");
    expect(recorded.metadata["landedOutside"].commit).toBe(git(repo, "rev-parse", "main"));
    expect(recorded.notes).toContain("landed outside tk close at");
    show(repo, id);
    run(repo, ["finish", id, "--session", "s1"]);
    expect((show(repo, id).notes ?? "").match(/landed outside tk close/g)).toHaveLength(1);
  });

  it("tk finish notices it too", () => {
    const { repo, id } = worked();
    git(repo, "merge", "--no-ff", "-q", "-m", "manual merge", `tk/${id}`);
    const finished = run(repo, ["finish", id, "--session", "s1"]);
    expect(finished.status, finished.stderr).toBe(0);
    expect(finished.stderr).toContain("outside tk close");
    expect(show(repo, id).metadata["landedOutside"]).toBeDefined();
  });

  it("a rebase-and-fast-forward by hand is noticed by the post-rewrite / post-merge hook sweep", () => {
    const { repo, id, path } = worked();
    git(path, "rebase", "main");
    git(repo, "merge", "--ff-only", `tk/${id}`);
    expect(run(repo, ["hooks", "run", "post-rewrite"]).status).toBe(0);
    expect(show(repo, id).metadata["landedOutside"]).toBeDefined();
    const sweep = json<Array<{ id: string }>>(repo, ["landed"]);
    expect(sweep).toEqual([]);
  });

  it("tk close afterwards closes cleanly without landing again", () => {
    const { repo, id, path } = worked();
    git(repo, "merge", "--no-ff", "-q", "-m", "manual merge", `tk/${id}`);
    const mainBefore = git(repo, "rev-parse", "main");
    json(repo, ["set-state", id, "approved"]);
    const closed = run(repo, ["close", id]);
    expect(closed.status, closed.stderr).toBe(0);
    expect(closed.stderr).toContain("outside tk close");
    expect(git(repo, "rev-parse", "main")).toBe(mainBefore);
    const after = show(repo, id);
    expect(after.status).toBe("closed");
    expect(after.metadata["landed"]).toBeUndefined();
    expect(run(repo, ["close", id]).status).toBe(0);
    expect(Bun.spawnSync(["test", "-d", path]).exitCode).not.toBe(0);
  });

  it("a nothing-to-merge branch and a tk-landed task are never flagged", () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "tk-reopen-")));
    dirs.push(repo);
    git(repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "a\n");
    git(repo, "add", "a.txt");
    git(repo, "commit", "-q", "-m", "init");
    json(repo, ["init", "--prefix", "tk"]);
    const { id } = json<{ id: string }>(repo, ["create", "empty"]);
    json(repo, ["work", id]);
    expect(run(repo, ["show", id]).stderr).not.toContain("outside tk close");
    expect(show(repo, id).metadata["landedOutside"]).toBeUndefined();
  });

  it("reopening a hand-merged, closed task starts a fresh round too", () => {
    const { repo, id } = worked();
    git(repo, "merge", "--no-ff", "-q", "-m", "manual merge", `tk/${id}`);
    json(repo, ["set-state", id, "approved"]);
    expect(run(repo, ["close", id]).status).toBe(0);
    expect(run(repo, ["reopen", id]).status).toBe(0);
    const rounds = show(repo, id).metadata["rounds"] as Array<Record<string, any>>;
    expect(rounds).toHaveLength(1);
    expect(rounds[0]!["landedOutside"].branchHead).toBeDefined();
  });
});
