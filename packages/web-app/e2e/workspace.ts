/**
 * The one throwaway tk workspace for the e2e runs (task flow and review flow): a git repo with two
 * ready-to-review tasks that each carry one evidence image (TK_E2E_IDS), and one in-progress task
 * with a worktree and a committed change (a modified file, a new code file, a modified doc) plus a
 * PNG as evidence (TK_E2E_TASK), and two ready-to-review tasks with a worktree and a committed file each (TK_E2E_BUNDLE). Built with the real `tk` CLI. Created once per run (the paths ride
 * in env vars, which Playwright workers inherit), outside the repo.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const tkEntry = join(import.meta.dirname, "..", "..", "cli", "src", "tk.ts");

export interface E2eWorkspace { readonly root: string; readonly state: string; readonly ids: readonly string[]; readonly reviewTask: string; readonly bundle: readonly string[] }

export const ensureWorkspace = (): E2eWorkspace => {
  const existing = process.env["TK_E2E_WORKSPACE"];
  if (existing !== undefined) {
    return { root: existing, state: process.env["TK_E2E_STATE"]!, ids: process.env["TK_E2E_IDS"]!.split(","), reviewTask: process.env["TK_E2E_TASK"]!, bundle: process.env["TK_E2E_BUNDLE"]!.split(",") };
  }
  const base = realpathSync(mkdtempSync(join(tmpdir(), "tk-e2e-ws-")));
  const root = join(base, "repo");
  const state = join(base, "state");
  const env = { ...process.env, TK_STATE_DIR: state, GIT_AUTHOR_NAME: "e2e", GIT_AUTHOR_EMAIL: "e2e@example.test", GIT_COMMITTER_NAME: "e2e", GIT_COMMITTER_EMAIL: "e2e@example.test" };
  const runIn = (cwd: string, command: string, args: readonly string[]): string => execFileSync(command, args, { cwd, env, encoding: "utf8" });
  const run = (command: string, args: readonly string[]): string => runIn(root, command, args);
  mkdirSync(root, { recursive: true });
  run("git", ["init", "-q", "-b", "main"]);
  writeFileSync(join(root, "a.txt"), "one\ntwo\nthree\n");
  writeFileSync(join(root, "README.md"), "# Title\n\nfirst paragraph\n");
  run("git", ["add", "."]);
  run("git", ["commit", "-q", "-m", "base"]);
  const tk = (...args: string[]): string => run("bun", [tkEntry, ...args]);
  tk("init");
  writeFileSync(join(root, "mock.png"), Buffer.from(PNG, "base64"));
  const ids = ["E2E first task", "E2E second task"].map((title) => tk("q", title).trim().split("\n").pop()!);
  for (const id of ids) {
    tk("attach", id, "--evidence", "mock.png", "--kind", "mock");
    tk("update", id, "--status", "ready-to-review");
  }
  // The review task: a worktree with a committed change and one evidence image.
  const reviewTask = tk("q", "Review the fixture change").trim().split("\n").pop()!;
  tk("work", reviewTask);
  const worktree = join(root, ".worktrees", `${root.split("/").pop()}-${reviewTask}`);
  const wgit = (...args: string[]): string => runIn(worktree, "git", args);
  writeFileSync(join(worktree, "a.txt"), "one\nTWO\nthree\nfour\n");
  mkdirSync(join(worktree, "src"), { recursive: true });
  writeFileSync(join(worktree, "src", "b.ts"), "export const b = 1;\nexport const c = 2;\n");
  writeFileSync(join(worktree, "README.md"), "# Title\n\nfirst paragraph\n\nsecond paragraph\n");
  wgit("add", ".");
  wgit("commit", "-q", "-m", "change");
  tk("attach", reviewTask, "--evidence", "mock.png", "--kind", "after");
  // A review bundle: two ready-to-review tasks that each have a worktree and a committed change (for `tk review a b`).
  const bundle = ["Bundle first", "Bundle second"].map((title, index) => {
    const id = tk("q", title).trim().split("\n").pop()!;
    tk("work", id);
    const dir = join(root, ".worktrees", `${root.split("/").pop()}-${id}`);
    writeFileSync(join(dir, `bundle-${index}.ts`), `export const n = ${index};\nexport const m = ${index + 1};\n`);
    runIn(dir, "git", ["add", "."]);
    runIn(dir, "git", ["commit", "-q", "-m", `bundle ${index}`]);
    tk("attach", id, "--evidence", "mock.png", "--kind", "after");
    tk("update", id, "--status", "ready-to-review");
    return id;
  });
  process.env["TK_E2E_BUNDLE"] = bundle.join(",");
  process.env["TK_E2E_TASK"] = reviewTask;
  process.env["TK_E2E_WORKSPACE"] = root;
  process.env["TK_E2E_STATE"] = state;
  process.env["TK_E2E_IDS"] = ids.join(",");
  return { root, state, ids, reviewTask, bundle };
};
