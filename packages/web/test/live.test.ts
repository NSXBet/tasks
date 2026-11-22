import { appendFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gitDiffPatch } from "@tasks/git";
import { PROTOCOL_VERSION } from "@tasks/rpc";
import { startWebServer } from "../src/server";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
function workspace(): string { const value = mkdtempSync(join(tmpdir(), "tk-web-live-")); dirs.push(value); return value; }
function tk<T>(directory: string, args: readonly string[]): T {
  const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args, "--json"], { stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
  return JSON.parse(new TextDecoder().decode(result.stdout)) as T;
}
function git(directory: string, ...args: readonly string[]): void {
  const result = Bun.spawnSync(["git", "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`);
}
/** A tk workspace in a git repo with one tracked file and one issue under `tk work`. */
function repoWithWorktree(): { readonly repo: string; readonly id: string; readonly worktree: string; readonly base: string } {
  const repo = realpathSync(workspace()); // macOS /var → /private/var symlink
  git(repo, "init", "-q", "-b", "main");
  Bun.spawnSync(["mkdir", "-p", join(repo, "src")]);
  appendFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  tk(repo, ["init", "--prefix", "tk"]);
  const { id } = tk<{ id: string }>(repo, ["create", "live review"]);
  const work = tk<{ path: string; base: string }>(repo, ["work", id]);
  return { repo, id, worktree: work.path, base: work.base };
}
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

type Frame = Record<string, unknown>;
/** `/ws` consumer: `next(pred)` resolves with the first matching frame within the deadline. */
const openEvents = async (url: string): Promise<{ next: (pred: (frame: Frame) => boolean, ms?: number) => Promise<{ match: Frame | null; seen: Frame[] }>; close: () => Promise<void> }> => {
  const socket = new WebSocket(`${url.replace("http", "ws")}/ws`);
  const seen: Frame[] = [];
  socket.onmessage = (message) => { seen.push(JSON.parse(String(message.data)) as Frame); };
  await new Promise<void>((resolve, reject) => { socket.onopen = () => resolve(); socket.onerror = () => reject(new Error("ws failed")); });
  const next = async (pred: (frame: Frame) => boolean, ms = 15_000): Promise<{ match: Frame | null; seen: Frame[] }> => {
    const deadline = Date.now() + ms;
    for (;;) {
      const match = seen.find(pred) ?? null;
      if (match !== null || Date.now() > deadline) return { match, seen };
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  return { next, close: async () => { socket.close(); } };
};
const isReview = (id: string, reason: string) => (frame: Frame): boolean => frame["type"] === "review" && frame["id"] === id && frame["reason"] === reason;
/** One `/api/rpc` call; the value of an ok answer. */
const rpc = async <T,>(url: string, method: string, params: Record<string, unknown>): Promise<T> => {
  const response = await fetch(`${url}/api/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ v: PROTOCOL_VERSION, method, params }) });
  const body = await response.json() as { ok?: boolean; value: T };
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body.value;
};
/**
 * Waits until the server has registered its watchers and seeded the branch heads (the sync pass is async and
 * slow under load). The wait is on the server's own readiness, never a fixed delay.
 */
const settle = (server: { readonly watchersReady: () => Promise<void> }): Promise<void> => server.watchersReady();

describe("tk web live review", () => {
  it("worktree edit pushes a review frame and the payload carries the uncommitted edit", async () => {
    const { repo, id, worktree, base } = repoWithWorktree();
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    const events = await openEvents(server.url);
    try {
      await settle(server);
      appendFileSync(join(worktree, "src", "a.ts"), "export const live = 2;\n");
      const { match, seen } = await events.next(isReview(id, "worktree"));
      expect(match, JSON.stringify(seen)).not.toBeNull();
      expect(match).toEqual({ project: expect.stringMatching(/-[0-9a-f]{6}$/), type: "review", id, reason: "worktree" });
      const payload = await rpc<{ patch: string | null }>(server.url, "review.get", { id });
      expect(payload.patch).toContain("+export const live = 2;");
      expect(payload.patch).toBe(await gitDiffPatch(worktree, base, null, { fullIndex: true }));
    } finally {
      await events.close();
      await server.close();
    }
  }, 45_000);

  it("an untracked new file (never git-added) lands in the patch, changes and minimap live (tasks-n5xi)", async () => {
    const { repo, id, worktree } = repoWithWorktree();
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    const events = await openEvents(server.url);
    try {
      await settle(server);
      writeFileSync(join(worktree, "src", "fresh.ts"), "export const fresh = 1;\n"); // NO git add, NO add -N
      const { match, seen } = await events.next(isReview(id, "worktree"));
      expect(match, JSON.stringify(seen)).not.toBeNull();
      const payload = await rpc<{ patch: string | null }>(server.url, "review.get", { id });
      expect(payload.patch).toContain("+++ b/src/fresh.ts");
      expect(payload.patch).toContain("--- /dev/null");
      const view = await rpc<{
        changes: ReadonlyArray<{ kind: string; name: string; path: string; status: string | null }>;
        minimap: ReadonlyArray<{ path: string }>;
      }>(server.url, "review.taskview", { id });
      expect(view.changes).toContainEqual(expect.objectContaining({ kind: "file", name: "fresh.ts", status: "A" }));
      expect(view.minimap.some((bar) => bar.path === "src/fresh.ts")).toBe(true);
      const cached = Bun.spawnSync(["git", "diff", "--cached", "--name-only"], { cwd: worktree, stdout: "pipe" });
      expect(new TextDecoder().decode(cached.stdout).trim()).toBe("");
    } finally {
      await events.close();
      await server.close();
    }
  }, 45_000);

  it("worktree commit pushes a branch frame", async () => {
    const { repo, id, worktree } = repoWithWorktree();
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    const events = await openEvents(server.url);
    try {
      await settle(server);
      git(worktree, "commit", "--allow-empty", "-qm", "x");
      const { match, seen } = await events.next(isReview(id, "branch"));
      expect(match, JSON.stringify(seen)).not.toBeNull();
      expect(match).toEqual({ project: expect.stringMatching(/-[0-9a-f]{6}$/), type: "review", id, reason: "branch" });
      const payload = await rpc<{ commits: unknown[] }>(server.url, "review.get", { id });
      expect(payload.commits).toHaveLength(1);
    } finally {
      await events.close();
      await server.close();
    }
  }, 45_000);

  it("review verbs follow a repoint to the active workspace", async () => {
    const first = repoWithWorktree();
    const second = repoWithWorktree();
    const server = await startWebServer({ appDist: null, root: first.repo, port: 0 });
    try {
      const opened = await fetch(`${server.url}/api/open`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: second.repo }) });
      expect(opened.status).toBe(200);
      const payload = await rpc<{ id: string; worktree: string | null; branch: string | null; head: string | null; patchError: string | null }>(server.url, "review.get", { id: second.id });
      expect(payload).toMatchObject({ id: second.id, worktree: second.worktree, branch: `tk/${second.id}`, patchError: null });
      // The head resolves only in the second repo — proof the route used the active root, not the boot root.
      expect(payload.head).toMatch(/^[0-9a-f]{40}$/);
    } finally {
      await server.close();
    }
  }, 45_000);
});
