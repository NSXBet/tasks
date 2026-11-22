/**
 * ROADMAP Phase 5 SC3 end to end (05-04): a web edit writes the worktree file
 * and shows up in the TUI's diff contract; a web comment lands in the task
 * store the TUI reads (and in `tk show`).
 */
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gitDiffPatch } from "@tasks/git";
import { taskStoreCommentStore } from "@tasks/review";
import { PROTOCOL_VERSION } from "@tasks/rpc";
import { openSurfaceStore } from "@tasks/surface";
import { startWebServer } from "../src/server";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function run(directory: string, args: readonly string[]): string {
  const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args], { stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
  return new TextDecoder().decode(result.stdout);
}
const tk = <T>(directory: string, args: readonly string[]): T => JSON.parse(run(directory, [...args, "--json"])) as T;
function git(directory: string, ...args: readonly string[]): void {
  const result = Bun.spawnSync(["git", "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`);
}

/** A tk workspace in a git repo: one task under `tk work`, one without a worktree. */
function fixture(): { readonly repo: string; readonly id: string; readonly bare: string; readonly worktree: string; readonly base: string } {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "tk-web-edit-")));
  dirs.push(repo);
  git(repo, "init", "-q", "-b", "main");
  Bun.spawnSync(["mkdir", "-p", join(repo, "src")]);
  appendFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  tk(repo, ["init", "--prefix", "tk"]);
  const { id } = tk<{ id: string }>(repo, ["create", "edit loop"]);
  const { id: bare } = tk<{ id: string }>(repo, ["create", "no worktree"]);
  const work = tk<{ path: string; base: string }>(repo, ["work", id]);
  return { repo, id, bare, worktree: work.path, base: work.base };
}

describe("web edit + comment loop (SC3)", () => {
  it("base reads are byte-exact; edits land in the worktree and the TUI diff; comments land in the store", async () => {
    const { repo, id, bare, worktree, base } = fixture();
    appendFileSync(join(worktree, "src", "new.ts"), "export const n = 0;\n");
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    type Answer = { ok: boolean; value?: any; error?: { kind: string } };
    const call = async (method: string, params: Record<string, unknown>): Promise<Answer> =>
      (await (await fetch(`${server.url}/api/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ v: PROTOCOL_VERSION, method, params }) })).json()) as Answer;
    let closed = false;
    try {
      // Base side: exact bytes at the pinned base; files added on the branch are missing.
      const baseRead = await call("review.file.read", { id, path: "src/a.ts", side: "base" });
      expect(baseRead.value.contents).toBe("export const a = 1;\n");
      expect((await call("review.file.read", { id, path: "src/new.ts", side: "base" })).ok).toBe(false);
      expect((await call("review.file.read", { id, path: "src/a.ts", side: "theirs" })).ok).toBe(false);

      // Edit through the write verb.
      expect((await call("review.file.write", { id, path: "src/a.ts", contents: "export const a = 2;\n" })).ok).toBe(true);
      expect(readFileSync(join(worktree, "src", "a.ts"), "utf8")).toBe("export const a = 2;\n");
      // The TUI review source's exact call (packages/tui/src/review/source.ts).
      const tuiPatch = await gitDiffPatch(worktree, base, null, {});
      expect(tuiPatch).toContain("+export const a = 2;");
      const payload = (await call("review.get", { id })).value as { patch: string | null };
      expect(payload.patch).toContain("+export const a = 2;");

      // Writes never fall back to the main checkout, and stay under the worktree.
      const noWorktree = await call("review.file.write", { id: bare, path: "src/a.ts", contents: "clobber\n" });
      expect(noWorktree.error?.kind).toBe("no_worktree");
      expect(readFileSync(join(repo, "src", "a.ts"), "utf8")).toBe("export const a = 1;\n");
      const escape = await call("review.file.write", { id, path: "../x", contents: "x" });
      expect(escape.error?.kind).toBe("escape");
      expect(existsSync(join(worktree, "..", "x"))).toBe(false);

      // Web comment → task store.
      expect((await call("review.thread.create", { id, filePath: "src/a.ts", line: 1, side: "new", body: "web note" })).ok).toBe(true);
      const shown = run(repo, ["show", id]);
      expect(shown).toContain("REVIEW (1)");
      expect(shown).toContain("web note");

      await server.close();
      closed = true;
      const store = await openSurfaceStore(repo, { actor: "tui" });
      try {
        const { threads } = await taskStoreCommentStore(store).listThreads(id);
        expect(threads).toHaveLength(1);
        expect(threads[0]).toMatchObject({ filePath: "src/a.ts" });
        expect(threads[0]!.comments[0]!.body).toContain("web note");
      } finally {
        await store.close();
      }
    } finally {
      if (!closed) await server.close();
    }
  }, 60_000);
});
