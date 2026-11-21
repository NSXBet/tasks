/**
 * tasks-yexz: every hand-written Review REST route has a verb on `/api/rpc`
 * with the same behaviour, guards and error kinds, and `/ws` carries the
 * `review` frames the SSE stream does.
 */
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HARNESS_REGISTRY } from "@tasks/domain";
import { PROTOCOL_VERSION, verbNames } from "@tasks/rpc";
import { startWebServer, type WebServer } from "../src/server";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
const servers: WebServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const tk = <T>(directory: string, args: readonly string[]): T => {
  const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args, "--json"], { stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
  return JSON.parse(new TextDecoder().decode(result.stdout)) as T;
};
const git = (directory: string, ...args: readonly string[]): void => {
  const result = Bun.spawnSync(["git", "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`);
};

/** A tk workspace in a git repo: one task under `tk work` (with a markdown doc and an edit), one without a worktree. */
const fixture = (): { readonly repo: string; readonly id: string; readonly bare: string; readonly worktree: string } => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "tk-web-rv-")));
  dirs.push(repo);
  git(repo, "init", "-q", "-b", "main");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(repo, "README.md"), "# Title\n\nbody\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  tk(repo, ["init", "--prefix", "tk"]);
  const { id } = tk<{ id: string }>(repo, ["create", "review verbs"]);
  const { id: bare } = tk<{ id: string }>(repo, ["create", "no worktree"]);
  const work = tk<{ path: string }>(repo, ["work", id]);
  appendFileSync(join(work.path, "src", "a.ts"), "export const b = 2;\n");
  return { repo, id, bare, worktree: work.path };
};

const start = async (repo: string): Promise<{ server: WebServer; rpc: <T = any>(method: string, params?: Record<string, unknown>) => Promise<{ ok: boolean; value?: T; error?: { kind: string; message: string } }>; rest: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }> }> => {
  const server = await startWebServer({ appDist: null, root: repo, port: 0 });
  servers.push(server);
  const rpc = async <T,>(method: string, params: Record<string, unknown> = {}) => {
    const response = await fetch(`${server.url}/api/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ v: PROTOCOL_VERSION, method, params }) });
    return await response.json() as { ok: boolean; value?: T; error?: { kind: string; message: string } };
  };
  const rest = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, json: await response.json() as any };
  };
  return { server, rpc, rest };
};

describe("review verbs", () => {
  it("are all in the verb table", () => {
    for (const name of ["review.get", "review.taskview", "review.file.read", "review.file.write", "review.thread.list", "review.thread.create", "review.thread.reply", "review.thread.editComment", "review.thread.setStatus", "review.send", "workspace.commit", "workspace.pr"]) {
      expect(verbNames()).toContain(name);
    }
  });

  it("board.get carries the harness registry, as /api/board does", async () => {
    const { repo } = fixture();
    const { rpc, rest } = await start(repo);
    const verb = await rpc<{ harnesses: unknown }>("board.get");
    expect(verb.value!.harnesses).toEqual(JSON.parse(JSON.stringify(HARNESS_REGISTRY)));
    const board = await rest("GET", "/api/board");
    expect(board.json.harnesses).toEqual(verb.value!.harnesses);
  });

  it("review.get and review.taskview return what the REST routes return", async () => {
    const { repo, id } = fixture();
    const { rpc, rest } = await start(repo);
    const got = await rpc("review.get", { id });
    expect(got.ok).toBe(true);
    expect((got.value as { patch: string }).patch).toContain("+export const b = 2;");
    expect(got.value).toEqual((await rest("GET", `/api/review/${id}`)).json);
    const view = await rpc("review.taskview", { id });
    expect(view.ok).toBe(true);
    expect(view.value).toEqual((await rest("GET", `/api/review/${id}/taskview`)).json);
    const missing = await rpc("review.get", { id: "tk-nope" });
    expect(missing).toMatchObject({ ok: false, error: { kind: "not_found" } });
    expect((await rest("GET", "/api/review/tk-nope")).status).toBe(404);
  });

  it("review.file.read: worktree, base side, doc render, and the guards", async () => {
    const { repo, id, bare } = fixture();
    const { rpc, rest } = await start(repo);
    const q = (path: string, extra = "") => `/api/review/${id}/file?path=${encodeURIComponent(path)}${extra}`;
    const live = await rpc("review.file.read", { id, path: "src/a.ts" });
    expect(live.value).toEqual({ contents: "export const a = 1;\nexport const b = 2;\n" });
    expect(live.value).toEqual((await rest("GET", q("src/a.ts"))).json);
    const base = await rpc("review.file.read", { id, path: "src/a.ts", side: "base" });
    expect(base.value).toEqual({ contents: "export const a = 1;\n" });
    expect(base.value).toEqual((await rest("GET", q("src/a.ts", "&side=base"))).json);
    // Bad side, escape, missing: same refusal, same kind family as REST.
    expect(await rpc("review.file.read", { id, path: "src/a.ts", side: "theirs" })).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect((await rest("GET", q("src/a.ts", "&side=theirs"))).status).toBe(400);
    expect(await rpc("review.file.read", { id, path: "../x" })).toMatchObject({ ok: false, error: { kind: "escape" } });
    expect(await rpc("review.file.read", { id, path: "/etc/passwd" })).toMatchObject({ ok: false, error: { kind: "escape" } });
    expect((await rest("GET", q("../x"))).json.error.kind).toBe("escape");
    expect(await rpc("review.file.read", { id, path: "src/none.ts" })).toMatchObject({ ok: false, error: { kind: "missing" } });
    // render=doc: markdown only.
    const doc = await rpc<{ contents: string; blocks?: unknown[] }>("review.file.read", { id, path: "README.md", render: "doc" });
    expect(doc.value!.blocks?.length).toBeGreaterThan(0);
    expect(doc.value).toEqual((await rest("GET", q("README.md", "&render=doc"))).json);
    const code = await rpc<{ blocks?: unknown }>("review.file.read", { id, path: "src/a.ts", render: "doc" });
    expect(code.value!.blocks).toBeUndefined();
    // A task with no worktree reads the workspace root.
    expect((await rpc("review.file.read", { id: bare, path: "src/a.ts" })).value).toEqual({ contents: "export const a = 1;\n" });
  });

  it("review.file.write writes into the worktree only", async () => {
    const { repo, id, bare, worktree } = fixture();
    const { rpc } = await start(repo);
    expect((await rpc("review.file.write", { id, path: "src/a.ts", contents: "export const a = 3;\n" })).ok).toBe(true);
    expect(readFileSync(join(worktree, "src", "a.ts"), "utf8")).toBe("export const a = 3;\n");
    expect(await rpc("review.file.write", { id: bare, path: "src/a.ts", contents: "x" })).toMatchObject({ ok: false, error: { kind: "no_worktree" } });
    expect(readFileSync(join(repo, "src", "a.ts"), "utf8")).toBe("export const a = 1;\n");
    expect(await rpc("review.file.write", { id, path: "../x", contents: "x" })).toMatchObject({ ok: false, error: { kind: "escape" } });
    expect(await rpc("review.file.write", { id, path: "src/a.ts", contents: 5 })).toMatchObject({ ok: false, error: { kind: "param_invalid" } });
  });

  it("threads: create (normalised), list, reply, edit, status, send match the REST routes", async () => {
    const { repo, id } = fixture();
    const { rpc, rest } = await start(repo);
    // threadInputFrom: `evidence:` prefix stripped, line floored, endLine kept only past line, side old|new only.
    const created = await rpc<{ id: string; filePath: string; line?: number; endLine?: number; side?: string; comments: { id: string; body: string }[] }>("review.thread.create", { id, filePath: "src/a.ts", body: "check this", line: 3.9, endLine: 5.2, side: "sideways" });
    expect(created.ok, JSON.stringify(created)).toBe(true);
    expect(created.value).toMatchObject({ filePath: "src/a.ts", line: 3, endLine: 5, status: "open" });
    expect(created.value!.side).toBeUndefined();
    const evidence = await rpc<{ filePath: string; evidenceId?: string }>("review.thread.create", { id, evidenceId: "evidence:ev-abc123", body: "on the image" });
    expect(evidence.value).toMatchObject({ filePath: "evidence:ev-abc123", evidenceId: "ev-abc123" });
    expect(await rpc("review.thread.create", { id, body: "no place" })).toMatchObject({ ok: false, error: { kind: "validation" } });
    const viaRest = await rest("POST", `/api/review/${id}/threads`, { filePath: "src/a.ts", body: "same shape", line: 3.9, endLine: 5.2, side: "sideways" });
    expect(Object.keys(viaRest.json).sort()).toEqual(Object.keys(created.value!).sort());
    expect(viaRest.json).toMatchObject({ filePath: "src/a.ts", line: 3, endLine: 5 });

    const list = await rpc("review.thread.list", { id });
    expect(list.value).toEqual((await rest("GET", `/api/review/${id}/threads`)).json);
    expect((list.value as { threads: unknown[] }).threads).toHaveLength(3);

    const threadId = created.value!.id;
    const replied = await rpc<{ comments: { id: string; body: string }[] }>("review.thread.reply", { id, thread: threadId, body: "a reply" });
    expect(replied.value!.comments).toHaveLength(2);
    const commentId = replied.value!.comments[1]!.id;
    const edited = await rpc<{ comments: { id: string; body: string; editedAt?: string }[] }>("review.thread.editComment", { id, thread: threadId, comment: commentId, body: "edited reply" });
    const editedComment = edited.value!.comments.find((c) => c.id === commentId)!;
    expect(editedComment.body).toContain("edited reply");
    expect(editedComment.editedAt).toBeDefined();
    expect(await rpc("review.thread.reply", { id, thread: "nope", body: "x" })).toMatchObject({ ok: false, error: { kind: "not_found" } });
    expect((await rest("POST", `/api/review/${id}/threads/nope`, { body: "x" })).status).toBe(404);

    // `sent` is never a target status.
    expect(await rpc("review.thread.setStatus", { id, thread: threadId, status: "sent" })).toMatchObject({ ok: false, error: { kind: "param_invalid" } });
    expect((await rest("POST", `/api/review/${id}/threads/${threadId}/status`, { status: "sent" })).status).toBe(400);
    const resolved = await rpc<{ status: string }>("review.thread.setStatus", { id, thread: threadId, status: "resolved" });
    expect(resolved.value!.status).toBe("resolved");
    expect((await rpc<{ status: string }>("review.thread.setStatus", { id, thread: threadId, status: "open" })).value!.status).toBe("open");

    // send: open -> sent; the REST route then has nothing left to send.
    const sent = await rpc<{ sent: { id: string }[]; counts: { sent: number } }>("review.send", { id });
    expect(sent.ok).toBe(true);
    expect(sent.value!.sent.length).toBe(3);
    expect(sent.value!.counts.sent).toBe(3);
    const again = await rest("POST", `/api/review/${id}/comments/send`, {});
    expect(again.json.sent).toEqual([]);
    expect(Object.keys(again.json).sort()).toEqual(Object.keys(sent.value!).sort());
    // sent threads can still be resolved.
    expect((await rpc<{ status: string }>("review.thread.setStatus", { id, thread: threadId, status: "dismissed" })).value!.status).toBe("dismissed");
  });

  it("workspace.commit commits the worktree; workspace.pr refuses an unworked task", async () => {
    const { repo, id, bare, worktree } = fixture();
    const { rpc } = await start(repo);
    expect(await rpc("workspace.commit", { id, message: "" })).toMatchObject({ ok: false, error: { kind: "runtime" } });
    const committed = await rpc<{ sha: string }>("workspace.commit", { id, message: "verb commit" });
    expect(committed.ok, JSON.stringify(committed)).toBe(true);
    expect(committed.value!.sha).toMatch(/^[0-9a-f]{7,}/);
    const log = Bun.spawnSync(["git", "log", "-1", "--format=%s"], { cwd: worktree, stdout: "pipe" });
    expect(new TextDecoder().decode(log.stdout).trim()).toBe("verb commit");
    expect(await rpc("workspace.commit", { id: bare, message: "x" })).toMatchObject({ ok: false, error: { kind: "runtime" } });
    expect(await rpc("workspace.pr", { id: bare })).toMatchObject({ ok: false, error: { kind: "runtime" } });
    expect(await rpc("workspace.pr", { id: "tk-nope" })).toMatchObject({ ok: false, error: { kind: "not_found" } });
  });
});

describe("/ws review frames", () => {
  it("a worktree file change pushes {project, type: review, id, reason: worktree}", async () => {
    const { repo, id, worktree } = fixture();
    const { server } = await start(repo);
    const socket = new WebSocket(`${server.url.replace("http", "ws")}/ws`);
    const frames: Record<string, unknown>[] = [];
    socket.onmessage = (message) => { frames.push(JSON.parse(String(message.data))); };
    await new Promise<void>((resolve, reject) => { socket.onopen = () => resolve(); socket.onerror = () => reject(new Error("ws failed")); });
    try {
      await new Promise((resolve) => setTimeout(resolve, 700)); // watchers register on the first board sync
      appendFileSync(join(worktree, "src", "a.ts"), "export const live = 9;\n");
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline && !frames.some((frame) => frame["type"] === "review" && frame["reason"] === "worktree")) await new Promise((resolve) => setTimeout(resolve, 100));
      const frame = frames.find((entry) => entry["type"] === "review" && entry["reason"] === "worktree");
      expect(frame, JSON.stringify(frames)).toBeDefined();
      expect(frame).toEqual({ project: expect.stringMatching(/-[0-9a-f]{6}$/), type: "review", id, reason: "worktree" });
    } finally {
      socket.close();
    }
  }, 20_000);
});
