import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { countConflictHunks, gitBranchStanding, gitRebaseAbort, gitRebaseContinue, gitRebaseInProgress, gitRebaseOntoBase } from "../src/index.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const git = (cwd: string, args: string): string => execSync(`git -c user.name=t -c user.email=t@t -c core.editor=true ${args}`, { cwd, stdio: "pipe" }).toString().trim();

/** main + tk/abc worktree with one commit; main then advances touching `file`. */
const repo = (file: string) => {
  const root = mkdtempSync(join(tmpdir(), "tk-rebase-"));
  dirs.push(root);
  git(root, "init -q -b main");
  writeFileSync(join(root, "shared.txt"), "one\n");
  git(root, "add shared.txt");
  git(root, "commit -q -m base");
  const worktree = join(root, ".worktrees", "abc");
  git(root, `worktree add -q -b tk/abc "${worktree}"`);
  writeFileSync(join(worktree, "shared.txt"), "work\n");
  git(worktree, "commit -q -am work");
  writeFileSync(join(root, file), "main\n");
  git(root, `add ${file}`);
  git(root, "commit -q -m advance");
  return { root, worktree };
};

describe("gitBranchStanding", () => {
  it("counts ahead/behind and predicts a clean update without touching trees", async () => {
    const r = repo("other.txt");
    const standing = await gitBranchStanding(r.root, "main", "tk/abc");
    expect(standing).toMatchObject({ ahead: 1, behind: 1, conflicts: false, conflictFiles: [] });
    expect(git(r.worktree, "status --porcelain")).toBe("");
  });
  it("predicts a conflict with its files", async () => {
    const r = repo("shared.txt");
    expect(await gitBranchStanding(r.root, "main", "tk/abc")).toMatchObject({ behind: 1, conflicts: true, conflictFiles: ["shared.txt"] });
  });
  it("is null for a missing branch", async () => {
    const r = repo("other.txt");
    expect(await gitBranchStanding(r.root, "main", "tk/nope")).toBeNull();
  });
});

describe("rebase lifecycle", () => {
  it("rebases cleanly and reports the new base", async () => {
    const r = repo("other.txt");
    const out = await gitRebaseOntoBase(r.worktree, "main");
    expect(out).toMatchObject({ ok: true, base: git(r.root, "rev-parse main") });
  });
  it("leaves a conflicted rebase in progress, then continues or aborts", async () => {
    const r = repo("shared.txt");
    const out = await gitRebaseOntoBase(r.worktree, "main");
    expect(out).toMatchObject({ ok: false, kind: "conflict", files: ["shared.txt"], hunks: { "shared.txt": 1 } });
    expect(await gitRebaseInProgress(r.worktree)).toBe(true);
    expect(await gitRebaseOntoBase(r.worktree, "main")).toMatchObject({ ok: false, kind: "refused" });
    expect(await gitRebaseContinue(r.worktree, "main")).toMatchObject({ ok: false, kind: "refused", reason: expect.stringContaining("conflict markers remain in shared.txt (1 hunk)") });
    writeFileSync(join(r.worktree, "shared.txt"), "merged\n");
    git(r.worktree, "add shared.txt");
    expect(await gitRebaseContinue(r.worktree, "main")).toMatchObject({ ok: true });
    expect(await gitRebaseInProgress(r.worktree)).toBe(false);
  });
  it("continue refuses leftover markers (even staged) and unstaged edits, naming the files; resolved and staged goes on", async () => {
    const r = repo("shared.txt");
    await gitRebaseOntoBase(r.worktree, "main");
    git(r.worktree, "add shared.txt"); // staged with the markers still in it
    expect(await gitRebaseContinue(r.worktree, "main")).toMatchObject({ ok: false, kind: "refused", reason: expect.stringContaining("shared.txt (1 hunk)") });
    writeFileSync(join(r.worktree, "shared.txt"), "merged\n");
    git(r.worktree, "add shared.txt");
    writeFileSync(join(r.worktree, "shared.txt"), "merged and edited\n");
    expect(await gitRebaseContinue(r.worktree, "main")).toMatchObject({ ok: false, kind: "refused", reason: expect.stringContaining("unstaged changes in shared.txt") });
    expect(await gitRebaseInProgress(r.worktree)).toBe(true);
    git(r.worktree, "add shared.txt");
    expect(await gitRebaseContinue(r.worktree, "main")).toMatchObject({ ok: true });
  });
  it("abort returns to the original tip", async () => {
    const r = repo("shared.txt");
    const before = git(r.worktree, "rev-parse HEAD");
    await gitRebaseOntoBase(r.worktree, "main");
    expect(await gitRebaseAbort(r.worktree)).toMatchObject({ ok: true });
    expect(git(r.worktree, "rev-parse HEAD")).toBe(before);
    expect(await gitRebaseAbort(r.worktree)).toMatchObject({ ok: false });
  });
  it("refuses a dirty worktree", async () => {
    const r = repo("other.txt");
    writeFileSync(join(r.worktree, "shared.txt"), "dirty\n");
    expect(await gitRebaseOntoBase(r.worktree, "main")).toMatchObject({ ok: false, kind: "refused" });
  });
});

describe("countConflictHunks", () => {
  it("counts <<<<<<< ... ======= ... >>>>>>> blocks; a lone ======= outside one is prose; an unclosed block counts", () => {
    const block = (n: number) => `<<<<<<< HEAD\nours${n}\n=======\ntheirs${n}\n>>>>>>> work\n`;
    expect(countConflictHunks("a\n" + block(1) + "b\n" + block(2))).toBe(2);
    expect(countConflictHunks("Title\n=======\ntext\n")).toBe(0);
    expect(countConflictHunks("<<<<<<< HEAD\nours\n=======\ntheirs\n")).toBe(1);
    expect(countConflictHunks("x <<<<<<< not a marker\n>>>>>>>x\n")).toBe(0);
  });
});
