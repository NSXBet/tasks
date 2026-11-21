/**
 * Landing at the surface level: `tk close` on an approved task lands the branch
 * (config strategy), freezes the changeset, then prunes; any refusal keeps the
 * task approved; a not-approved close is guarded by unmerged commits.
 */
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSurface, getOrThrow, type IssueUnitOfWork } from "../src/index.js";

const dirs: string[] = [];
const git = (cwd: string, args: string) => execSync(`git -c user.name=t -c user.email=t@t ${args}`, { cwd, stdio: "pipe" }).toString().trim();
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** Repo + workspace: main advanced past the pin, tk/abc worktree with one commit. */
const seeded = async (config: Record<string, unknown> = {}, conflict = false) => {
  const root = mkdtempSync(join(tmpdir(), "tk-landsurf-"));
  dirs.push(root);
  mkdirSync(join(root, ".tasks"));
  writeFileSync(join(root, ".tasks", "config.json"), `${JSON.stringify({ prefix: "tk", storage: { backend: "file" }, ...config })}\n`);
  writeFileSync(join(root, ".gitignore"), ".tasks/\n.worktrees/\n");
  git(root, "init -q -b main");
  writeFileSync(join(root, "shared.txt"), "one\n");
  git(root, "add .gitignore shared.txt");
  git(root, "commit -q -m base");
  const pin = git(root, "rev-parse main");
  const worktree = join(root, ".worktrees", "tk-abc");
  git(root, `worktree add -q -b tk/abc "${worktree}"`);
  writeFileSync(join(worktree, conflict ? "shared.txt" : "work.txt"), "work\n");
  git(worktree, "add -f .");
  git(worktree, "commit -q -m work");
  writeFileSync(join(root, conflict ? "shared.txt" : "main.txt"), "main\n");
  git(root, "add -A");
  git(root, "commit -q -m main-advance");
  const surface = await createSurface({ root });
  const created = await surface.create({ title: "Land me" });
  if (!created.ok) throw created.error;
  const id = created.value.id;
  await surface.store.transact(async (uow: IssueUnitOfWork) => {
    const issue = await getOrThrow(uow, id);
    await uow.save({ ...issue, status: "approved", branch: "tk/abc", metadata: { ...issue.metadata, worktree, changeset: { base: pin, baseBranch: "main" } } });
  });
  return { root, worktree, pin, surface, id };
};

const subjects = (root: string) => git(root, "log --format=%s main");

describe("tk close on an approved task", () => {
  it("lands with rebase (default), freezes exactly the task's work, and prunes", async () => {
    const { root, worktree, surface, id } = await seeded();
    const closed = await surface.status(id, { status: "closed" });
    if (!closed.ok) throw closed.error;
    expect(subjects(root)).toBe("work\nmain-advance\nbase");
    const frozen = closed.value.metadata["changeset"] as { commits: unknown[]; files: Array<{ path: string }>; counts: { additions: number } };
    expect(frozen.commits).toHaveLength(1);
    expect(frozen.files.map((file) => file.path)).toEqual(["work.txt"]);
    expect(frozen.counts.additions).toBe(1);
    expect(closed.value.metadata["worktreePruned"]).toMatchObject({ pruned: true, removedWorktree: true, removedBranch: true });
    expect(existsSync(worktree)).toBe(false);
    expect((closed.value.metadata["landed"] as { strategy: string }).strategy).toBe("rebase");
    await surface.store.close();
  });

  it("squash from config lands one commit, and prune still succeeds", async () => {
    const { root, worktree, surface, id } = await seeded({ merge: { strategy: "squash" } });
    writeFileSync(join(worktree, "more.txt"), "more\n");
    git(worktree, "add -f more.txt");
    git(worktree, "commit -q -m more");
    const closed = await surface.status(id, { status: "closed" });
    if (!closed.ok) throw closed.error;
    expect(subjects(root)).toBe(`Land me (${id})\nmain-advance\nbase`);
    expect(closed.value.metadata["worktreePruned"]).toMatchObject({ pruned: true, removedBranch: true });
    expect(existsSync(worktree)).toBe(false);
    const frozen = closed.value.metadata["changeset"] as { files: Array<{ path: string }> };
    expect(frozen.files.map((file) => file.path).sort()).toEqual(["more.txt", "work.txt"]);
    await surface.store.close();
  });

  it("a conflict refuses the close, leaves the task approved and every tree clean", async () => {
    const { root, worktree, surface, id } = await seeded({}, true);
    const mainBefore = git(root, "rev-parse main");
    const closed = await surface.status(id, { status: "closed" });
    expect(closed.ok).toBe(false);
    if (!closed.ok) expect(closed.error.message).toContain("shared.txt");
    const after = await surface.show(id);
    if (!after.ok) throw after.error;
    expect(after.value.status).toBe("approved");
    expect(after.value.metadata["landed"]).toBeUndefined();
    expect(git(root, "rev-parse main")).toBe(mainBefore);
    expect(git(root, "status --porcelain --untracked-files=no")).toBe("");
    expect(git(worktree, "status --porcelain")).toBe("");
    await surface.store.close();
  });

  it("a dirty task worktree refuses the close and keeps it approved", async () => {
    const { root, worktree, surface, id } = await seeded();
    writeFileSync(join(worktree, "scratch.txt"), "x\n");
    const closed = await surface.status(id, { status: "closed" });
    expect(closed.ok).toBe(false);
    const after = await surface.show(id);
    if (!after.ok) throw after.error;
    expect(after.value.status).toBe("approved");
    expect(subjects(root)).toBe("main-advance\nbase");
    await surface.store.close();
  });

  it("noMerge and merge.onClose=false close without landing", async () => {
    const a = await seeded();
    const closedA = await a.surface.status(a.id, { status: "closed", noMerge: true });
    if (!closedA.ok) throw closedA.error;
    expect(closedA.value.status).toBe("closed");
    expect(subjects(a.root)).toBe("main-advance\nbase");
    expect(closedA.value.metadata["landed"]).toBeUndefined();
    await a.surface.store.close();
    const b = await seeded({ merge: { onClose: false } });
    const closedB = await b.surface.status(b.id, { status: "closed" });
    if (!closedB.ok) throw closedB.error;
    expect(subjects(b.root)).toBe("main-advance\nbase");
    await b.surface.store.close();
  });

  it("an explicit strategy overrides the config", async () => {
    const { root, surface, id } = await seeded({ merge: { strategy: "squash" } });
    const closed = await surface.status(id, { status: "closed", strategy: "merge" });
    if (!closed.ok) throw closed.error;
    expect(git(root, "log -1 --format=%P main").split(" ")).toHaveLength(2);
    await surface.store.close();
  });
});

describe("tk close on a task that is not approved", () => {
  it("is refused while the branch has unmerged commits, unless forced", async () => {
    const { surface, id, root, worktree } = await seeded();
    await surface.status(id, { status: "in_progress" });
    const refused = await surface.status(id, { status: "closed" });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toContain("--force");
    const still = await surface.show(id);
    if (!still.ok) throw still.error;
    expect(still.value.status).toBe("in_progress");
    expect(existsSync(worktree)).toBe(true);
    const forced = await surface.status(id, { status: "closed", force: true });
    if (!forced.ok) throw forced.error;
    expect(forced.value.status).toBe("closed");
    expect(subjects(root)).toBe("main-advance\nbase");
    await surface.store.close();
  });

  it("closes as today when the branch has nothing unmerged", async () => {
    const { surface, id, root } = await seeded();
    git(root, "merge -q --no-edit tk/abc");
    await surface.status(id, { status: "in_progress" });
    const closed = await surface.status(id, { status: "closed" });
    if (!closed.ok) throw closed.error;
    expect(closed.value.status).toBe("closed");
    expect(closed.value.metadata["landed"]).toBeUndefined();
    expect(closed.value.metadata["worktreePruned"]).toMatchObject({ pruned: true });
    await surface.store.close();
  });
});
