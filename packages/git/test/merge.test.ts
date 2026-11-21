import { execSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gitLandBranch, gitWorktreeList, pruneClosedWorktree, type LandInput, type MergeStrategy } from "../src/index.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const git = (cwd: string, args: string): string => execSync(`git -c user.name=t -c user.email=t@t ${args}`, { cwd, stdio: "pipe" }).toString().trim();

/** main with one commit + worktree tk/abc holding one commit (work.txt); main then advances (main.txt) unless `advance` is false. */
const repo = (advance = true) => {
  const root = mkdtempSync(join(tmpdir(), "tk-merge-"));
  dirs.push(root);
  git(root, "init -q -b main");
  writeFileSync(join(root, "shared.txt"), "one\n");
  git(root, "add shared.txt");
  git(root, "commit -q -m base");
  const pin = git(root, "rev-parse main");
  const worktree = join(root, ".worktrees", "abc");
  git(root, `worktree add -q -b tk/abc "${worktree}"`);
  writeFileSync(join(worktree, "work.txt"), "work\n");
  git(worktree, "add -f work.txt");
  git(worktree, "commit -q -m work");
  if (advance) {
    writeFileSync(join(root, "main.txt"), "main\n");
    git(root, "add main.txt");
    git(root, "commit -q -m main-advance");
  }
  return { root, worktree, pin };
};

const input = (r: { worktree: string }, strategy: MergeStrategy): LandInput => ({ branch: "tk/abc", baseBranch: "main", worktree: r.worktree, strategy, message: "Do the work (tk-abc)" });
const clean = (cwd: string): string => git(cwd, "status --porcelain --untracked-files=no");

describe("gitLandBranch strategies", () => {
  it("rebase: rebases in the task worktree and fast-forwards the checked-out base", async () => {
    const r = repo();
    const out = await gitLandBranch(r.root, input(r, "rebase"));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(git(r.root, "rev-parse main")).toBe(out.landed);
    expect(git(r.root, "rev-parse tk/abc")).toBe(out.landed);
    expect(git(r.root, "log --format=%s main")).toBe("work\nmain-advance\nbase");
    expect(out.baseBefore).not.toBe(r.pin);
    expect(git(r.root, `rev-list --count ${out.baseBefore}..tk/abc`)).toBe("1");
    expect(existsSync(join(r.root, "work.txt"))).toBe(true);
    expect(clean(r.root)).toBe("");
  });

  it("merge: lands a --no-ff merge commit with two parents", async () => {
    const r = repo();
    const out = await gitLandBranch(r.root, input(r, "merge"));
    expect(out.ok).toBe(true);
    expect(git(r.root, "log -1 --format=%P main").split(" ")).toHaveLength(2);
    expect(git(r.root, "log -1 --format=%s main")).toBe("Do the work (tk-abc)");
    expect(git(r.root, "merge-base --is-ancestor tk/abc main && echo yes")).toBe("yes");
    expect(clean(r.root)).toBe("");
  });

  it("squash: one commit with the task message; the branch is not an ancestor", async () => {
    const r = repo();
    writeFileSync(join(r.worktree, "more.txt"), "more\n");
    git(r.worktree, "add -f more.txt");
    git(r.worktree, "commit -q -m more");
    const out = await gitLandBranch(r.root, input(r, "squash"));
    expect(out.ok).toBe(true);
    expect(git(r.root, "log -1 --format=%s main")).toBe("Do the work (tk-abc)");
    expect(git(r.root, "log -1 --format=%P main").split(" ")).toHaveLength(1);
    expect(git(r.root, "rev-list --count main")).toBe("3");
    expect(readFileSync(join(r.root, "more.txt"), "utf8")).toBe("more\n");
    expect(() => git(r.root, "merge-base --is-ancestor tk/abc main")).toThrow();
  });

  it("updates the ref when the base is not checked out anywhere", async () => {
    const r = repo();
    git(r.root, "checkout -q -b elsewhere");
    const out = await gitLandBranch(r.root, input(r, "squash"));
    expect(out.ok).toBe(true);
    if (out.ok) expect(git(r.root, "rev-parse main")).toBe(out.landed);
    expect(git(r.root, "branch --show-current")).toBe("elsewhere");
    expect((await gitWorktreeList(r.root)).some((entry) => entry.path.includes("tk-land-"))).toBe(false);
  });
});

describe("gitLandBranch refusals", () => {
  it("rebase conflict aborts and leaves both trees clean and untouched", async () => {
    const r = repo(false);
    writeFileSync(join(r.worktree, "shared.txt"), "branch\n");
    git(r.worktree, "commit -q -am branch-edit");
    writeFileSync(join(r.root, "shared.txt"), "main\n");
    git(r.root, "commit -q -am main-edit");
    const mainBefore = git(r.root, "rev-parse main");
    const branchBefore = git(r.root, "rev-parse tk/abc");
    const out = await gitLandBranch(r.root, input(r, "rebase"));
    expect(out).toMatchObject({ ok: false, kind: "conflict", files: ["shared.txt"] });
    expect(git(r.root, "rev-parse main")).toBe(mainBefore);
    expect(git(r.root, "rev-parse tk/abc")).toBe(branchBefore);
    expect(clean(r.root)).toBe("");
    expect(git(r.worktree, "status --porcelain")).toBe("");
    expect(existsSync(join(r.worktree, ".git"))).toBe(true);
    expect(git(r.worktree, "branch --show-current")).toBe("tk/abc");
  });

  it.each(["merge", "squash"] as const)("%s conflict leaves main and the task tree clean and no temp worktree", async (strategy) => {
    const r = repo(false);
    writeFileSync(join(r.worktree, "shared.txt"), "branch\n");
    git(r.worktree, "commit -q -am branch-edit");
    writeFileSync(join(r.root, "shared.txt"), "main\n");
    git(r.root, "commit -q -am main-edit");
    const mainBefore = git(r.root, "rev-parse main");
    const out = await gitLandBranch(r.root, input(r, strategy));
    expect(out).toMatchObject({ ok: false, kind: "conflict", files: ["shared.txt"] });
    expect(git(r.root, "rev-parse main")).toBe(mainBefore);
    expect(clean(r.root)).toBe("");
    expect(git(r.worktree, "status --porcelain")).toBe("");
    expect((await gitWorktreeList(r.root)).map((entry) => entry.path).filter((path) => path.includes("tk-land-"))).toEqual([]);
  });

  it("refuses a dirty task worktree", async () => {
    const r = repo();
    writeFileSync(join(r.worktree, "scratch.txt"), "x\n");
    const out = await gitLandBranch(r.root, input(r, "rebase"));
    expect(out).toMatchObject({ ok: false, kind: "refused" });
    expect(git(r.root, "log -1 --format=%s main")).toBe("main-advance");
  });

  it("refuses when the checked-out base has uncommitted tracked changes, but ignores untracked files", async () => {
    const r = repo();
    writeFileSync(join(r.root, "shared.txt"), "dirty\n");
    const refused = await gitLandBranch(r.root, input(r, "merge"));
    expect(refused).toMatchObject({ ok: false, kind: "refused" });
    expect(git(r.root, "log -1 --format=%s main")).toBe("main-advance");
    git(r.root, "checkout -q shared.txt");
    writeFileSync(join(r.root, "untracked.txt"), "keep\n");
    const landed = await gitLandBranch(r.root, input(r, "merge"));
    expect(landed.ok).toBe(true);
    expect(readFileSync(join(r.root, "untracked.txt"), "utf8")).toBe("keep\n");
  });

  it("refuses a missing branch", async () => {
    const r = repo();
    expect(await gitLandBranch(r.root, { ...input(r, "merge"), branch: "tk/none" })).toMatchObject({ ok: false, kind: "refused" });
  });
});

describe("squash landing and prune", () => {
  it("prune refuses a squashed branch without the landed record and accepts it with one", async () => {
    const r = repo();
    // Two commits so the squash is not patch-equivalent to any single branch commit.
    writeFileSync(join(r.worktree, "more.txt"), "more\n");
    git(r.worktree, "add -f more.txt");
    git(r.worktree, "commit -q -m more");
    const out = await gitLandBranch(r.root, input(r, "squash"));
    if (!out.ok) throw new Error("landing failed");
    const base = r.pin;
    const blind = await pruneClosedWorktree(r.root, { path: r.worktree, branch: "tk/abc", base, dryRun: true });
    expect(blind.reason).toContain("not fully merged");
    const proven = await pruneClosedWorktree(r.root, { path: r.worktree, branch: "tk/abc", base, landed: { commit: out.landed, branchHead: out.branchHead, baseBranch: "main" } });
    expect(proven).toMatchObject({ pruned: true, removedWorktree: true, removedBranch: true });
    expect(existsSync(r.worktree)).toBe(false);
  });

  it("the landed record stops counting once the branch moved on", async () => {
    const r = repo();
    const out = await gitLandBranch(r.root, input(r, "squash"));
    if (!out.ok) throw new Error("landing failed");
    writeFileSync(join(r.worktree, "late.txt"), "late\n");
    git(r.worktree, "add -f late.txt");
    git(r.worktree, "commit -q -m late");
    const result = await pruneClosedWorktree(r.root, { path: r.worktree, branch: "tk/abc", base: r.pin, landed: { commit: out.landed, branchHead: out.branchHead, baseBranch: "main" } });
    expect(result.pruned).toBe(false);
  });
});
