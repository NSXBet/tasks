/**
 * A throwaway tk workspace for the e2e runs: a git repo with two tasks that each
 * carry one evidence image and are ready-to-review. Created once per run (the
 * paths ride in env vars, which Playwright workers inherit), outside the repo.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const tkEntry = join(import.meta.dirname, "..", "..", "cli", "src", "tk.ts");

export interface E2eWorkspace { readonly root: string; readonly state: string; readonly ids: readonly string[] }

export const ensureWorkspace = (): E2eWorkspace => {
  const existing = process.env["TK_E2E_WORKSPACE"];
  if (existing !== undefined) {
    return { root: existing, state: process.env["TK_E2E_STATE"]!, ids: process.env["TK_E2E_IDS"]!.split(",") };
  }
  const base = mkdtempSync(join(tmpdir(), "tk-e2e-ws-"));
  const root = join(base, "repo");
  const state = join(base, "state");
  const env = { ...process.env, TK_STATE_DIR: state };
  const run = (command: string, args: readonly string[]): string => execFileSync(command, args, { cwd: root, env, encoding: "utf8" });
  execFileSync("mkdir", ["-p", root]);
  run("git", ["init", "-q", "."]);
  run("git", ["-c", "user.email=e2e@example.test", "-c", "user.name=e2e", "commit", "-q", "--allow-empty", "-m", "init"]);
  const tk = (...args: string[]): string => run("bun", [tkEntry, ...args]);
  tk("init");
  writeFileSync(join(root, "mock.png"), Buffer.from(PNG, "base64"));
  const ids = ["E2E first task", "E2E second task"].map((title) => tk("q", title).trim().split("\n").pop()!);
  for (const id of ids) {
    tk("attach", id, "--evidence", "mock.png", "--kind", "mock");
    tk("update", id, "--status", "ready-to-review");
  }
  process.env["TK_E2E_WORKSPACE"] = root;
  process.env["TK_E2E_STATE"] = state;
  process.env["TK_E2E_IDS"] = ids.join(",");
  return { root, state, ids };
};
