/**
 * 09-06: the web task view's one payload, the `review.taskview` verb —
 * changes tree, minimap, artifacts, sessions, workspace and comments derived
 * server-side through `@tasks/review/taskview` over a real `tk work` repo.
 */
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "@tasks/rpc";
import { renderDocBlocks, worktreeLabel } from "../src/review";
import { BLOB_SECURITY_HEADERS, startWebServer } from "../src/server";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function tk<T>(directory: string, args: readonly string[]): T {
  const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args, "--json"], { stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);
  return JSON.parse(new TextDecoder().decode(result.stdout)) as T;
}
function git(directory: string, ...args: readonly string[]): void {
  const result = Bun.spawnSync(["git", "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`);
}

/** A 1×1 PNG, so `tk attach --evidence` records `image/png`. */
const png = (): Buffer => {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (bytes: Buffer): number => { let c = 0xffffffff; for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(4); head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(body));
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from([0, 255, 0, 0]))), chunk("IEND", Buffer.alloc(0))]);
};

/** A tk workspace in a git repo: one task under `tk work` with an uncommitted edit to src/a.ts, one plain task. */
function fixture(): { readonly repo: string; readonly id: string; readonly bare: string; readonly worktree: string } {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "tk-web-taskview-")));
  dirs.push(repo);
  git(repo, "init", "-q", "-b", "main");
  Bun.spawnSync(["mkdir", "-p", join(repo, "src")]);
  appendFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  tk(repo, ["init", "--prefix", "tk"]);
  const { id } = tk<{ id: string }>(repo, ["create", "task view"]);
  const { id: bare } = tk<{ id: string }>(repo, ["create", "no branch"]);
  const work = tk<{ path: string }>(repo, ["work", id]);
  writeFileSync(join(work.path, "src", "a.ts"), "export const a = 2;\n");
  return { repo, id, bare, worktree: work.path };
}

interface ChangesRow { kind: string; depth: number; name: string; path: string; status: string | null; needsReview: boolean }
interface TaskView {
  stats: { path: string; status: string }[];
  changes: ChangesRow[];
  minimap: { path: string; hunkIndex: number; size: number; tone: string }[];
  artifacts: { counts: { src: number; edit: number; new: number; other: number }; groups: { label: string; rows: { key: string; kind: string; comments: number }[] }[] };
  evidence: { id: string; name: string; mime: string; kind: string | null }[];
  sessions: { id: string; state: string; label: string; updatedAt: string }[];
  workspace: { branch: string | null; base: string | null; worktree: string | null; worktreeLabel: string | null; host: string; dirty: number | null };
  comments: { counts: { open: number; resolved: number }; rows: { id: string; author: string; first: string; location: string; filePath: string | null; status: string }[] };
}

/** One `/api/rpc` call: the HTTP status and the `{ok, value | error}` answer. */
const call = async (url: string, method: string, params: Record<string, unknown>): Promise<{ status: number; ok: boolean; value: any; error?: { kind: string; message: string } }> => {
  const response = await fetch(`${url}/api/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ v: PROTOCOL_VERSION, method, params }) });
  const body = await response.json() as { ok: boolean; value?: unknown; error?: { kind: string; message: string } };
  return { status: response.status, ok: body.ok, value: body.value, ...(body.error === undefined ? {} : { error: body.error }) };
};
/** The value of an ok verb answer. */
const val = async <T,>(url: string, method: string, params: Record<string, unknown>): Promise<T> => {
  const answer = await call(url, method, params);
  expect(answer.ok, JSON.stringify(answer)).toBe(true);
  return answer.value as T;
};

describe("review.taskview (09-06)", () => {
  it("changes tree reads the worktree; a resolved thread clears the review dot; a branchless task is empty, not 500", async () => {
    const { repo, id, bare } = fixture();
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    try {
      const view = await val<TaskView>(server.url, "review.taskview", { id });
      expect(view.stats[0]?.path).toBe("src/a.ts");
      expect(view.changes).toContainEqual(expect.objectContaining({ kind: "dir", name: "src/", needsReview: true }));
      expect(view.changes).toContainEqual(expect.objectContaining({ kind: "file", name: "a.ts", status: "M", needsReview: true }));

      const created = await val<{ id: string }>(server.url, "review.thread.create", { id, filePath: "src/a.ts", line: 1, body: "x" });
      expect((await call(server.url, "review.thread.setStatus", { id, thread: created.id, status: "resolved" })).ok).toBe(true);
      const after = await val<TaskView>(server.url, "review.taskview", { id });
      expect(after.changes.find((row) => row.name === "a.ts")?.needsReview).toBe(false);
      // The COMMENTS preview row: prefix stripped, line location, file link target.
      expect(after.comments.rows).toEqual([expect.objectContaining({ first: "x", location: "src/a.ts:1", filePath: "src/a.ts", status: "resolved" })]);

      const empty = await val<TaskView>(server.url, "review.taskview", { id: bare });
      expect(empty.changes).toEqual([]);
      expect(empty.workspace.branch).toBeNull();
      expect(empty.workspace.dirty).toBeNull();
    } finally {
      await server.close();
    }
  });

  it("artifacts, workspace, minimap and sessions carry real data", async () => {
    const { repo, id } = fixture();
    const shot = join(repo, "shot.png");
    writeFileSync(shot, png());
    tk(repo, ["attach", id, "--evidence", shot, "--kind", "before"]);
    const shown = tk<{ attachments: { id?: string; kind?: string }[] }[]>(repo, ["show", id]);
    const evidenceId = shown[0]!.attachments.find((a) => a.kind === "evidence")!.id!;
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    try {
      expect((await call(server.url, "review.thread.create", { id, evidenceId, body: "this is the 500" })).ok).toBe(true);
      const view = await val<TaskView>(server.url, "review.taskview", { id });
      // The Evidence tab's items (R84): blob evidence with its kind; a task without any gets an empty list (R87).
      expect(view.evidence).toEqual([{ id: evidenceId, name: "shot.png", mime: "image/png", kind: "before" }]);
      expect(view.artifacts.counts.other).toBe(1);
      const evidenceRow = view.artifacts.groups.flatMap((g) => g.rows).find((row) => row.key === `evidence:${evidenceId}`);
      expect(evidenceRow?.comments).toBe(1);
      expect(view.comments.rows).toContainEqual(expect.objectContaining({ location: `evidence:${evidenceId}`, filePath: null }));
      expect(view.workspace.host.length).toBeGreaterThan(0);
      expect(view.workspace.dirty).toBeGreaterThanOrEqual(1);
      expect(view.workspace.branch).toBe(`tk/${id}`);
      expect(view.minimap.length).toBeGreaterThanOrEqual(1);
      expect(view.minimap[0]?.path).toBe("src/a.ts");
      expect(view.sessions).toEqual([]);
    } finally {
      await server.close();
    }

    tk(repo, ["finish", id, "--session", "s1"]);
    const again = await startWebServer({ appDist: null, root: repo, port: 0 });
    try {
      const view = await val<TaskView>(again.url, "review.taskview", { id });
      expect(view.sessions[0]?.label).toContain("session s1");
      expect(view.sessions[0]?.state).toBe("done");
    } finally {
      await again.close();
    }
  });

});

describe("diff modal + evidence out of the diff flow (09-07, R74)", () => {
  it("SVG evidence is an <img> target, never inlined markup; the blob URL is sandboxed against script execution", async () => {
    const { repo, id } = fixture();
    const mock = join(repo, "mock.svg");
    const marker = "SVG_SCRIPT_MARKER";
    writeFileSync(mock, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="window.${marker}=1"><script>window.${marker}=2</script><rect width="10" height="10"/></svg>`);
    tk(repo, ["attach", id, "--evidence", mock]);
    const evidenceId = tk<{ attachments: { id?: string; kind?: string }[] }[]>(repo, ["show", id])[0]!.attachments.find((a) => a.kind === "evidence")!.id!;
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    try {
      // The review and task-view payloads carry id + name + mime only: the client has no markup to inline.
      const reviewText = JSON.stringify(await val<{ evidence: unknown }>(server.url, "review.get", { id }));
      expect((JSON.parse(reviewText) as { evidence: unknown }).evidence).toEqual([{ id: evidenceId, name: "mock.svg", mime: "image/svg+xml", kind: null }]);
      expect(reviewText).not.toContain(marker);
      expect(reviewText).not.toContain("<script");
      const viewText = JSON.stringify(await val<TaskView>(server.url, "review.taskview", { id }));
      expect(viewText).not.toContain(marker);

      // The bytes themselves: stored mime, nosniff, and a CSP that disables script even on direct navigation.
      const blob = await fetch(`${server.url}/api/issue/${id}/blob/${evidenceId}`);
      expect(blob.status).toBe(200);
      expect(blob.headers.get("content-type")).toBe("image/svg+xml");
      expect(blob.headers.get("x-content-type-options")).toBe("nosniff");
      const csp = blob.headers.get("content-security-policy") ?? "";
      expect(csp).toBe(BLOB_SECURITY_HEADERS["content-security-policy"]!);
      const directives = csp.split(";").map((part) => part.trim());
      expect(directives).toContain("default-src 'none'");
      expect(directives).toContain("sandbox"); // bare sandbox: no allow-scripts, opaque origin
      expect(csp).not.toContain("script-src");
      expect(csp).not.toContain("allow-scripts");
      expect(await blob.text()).toContain(marker); // served verbatim — safety is the headers + <img>, not rewriting
    } finally {
      await server.close();
    }
  });

  it("review.get lists blob evidence; an evidence comment lands at evidence:<id>", async () => {
    const { repo, id, bare } = fixture();
    const shot = join(repo, "shot.png");
    writeFileSync(shot, png());
    tk(repo, ["attach", id, "--evidence", shot]);
    const evidenceId = tk<{ attachments: { id?: string; kind?: string }[] }[]>(repo, ["show", id])[0]!.attachments.find((a) => a.kind === "evidence")!.id!;
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    try {
      const payload = await val<{ evidence: unknown }>(server.url, "review.get", { id });
      expect(payload.evidence).toEqual([{ id: evidenceId, name: "shot.png", mime: "image/png", kind: null }]);
      // tasks-ndud: the evidence kind (`--kind mock|before|after`) rides the payload; re-tagging shows on the next read.
      const before = join(repo, "before.png");
      writeFileSync(before, png());
      tk(repo, ["attach", id, "--evidence", before, "--kind", "before"]);
      tk(repo, ["attach", id, "--evidence", shot, "--kind", "after"]);
      const tagged = await val<{ evidence: { name: string; kind: string | null }[] }>(server.url, "review.get", { id });
      expect(Object.fromEntries(tagged.evidence.map((entry) => [entry.name, entry.kind]))).toEqual({ "shot.png": "after", "before.png": "before" });
      expect(tagged.evidence.find((entry) => entry.name === "shot.png")).toEqual({ id: evidenceId, name: "shot.png", mime: "image/png", kind: "after" });
      expect(evidenceId).toMatch(/^ev-[a-z0-9]{6}$/);
      const plain = await val<{ evidence: unknown }>(server.url, "review.get", { id: bare });
      expect(plain.evidence).toEqual([]);

      const thread = await val<{ evidenceId?: string; filePath: string }>(server.url, "review.thread.create", { id, evidenceId, body: "this is the 500" });
      expect(thread.evidenceId).toBe(evidenceId);
      expect(thread.filePath).toBe(`evidence:${evidenceId}`);
      const view = await val<TaskView>(server.url, "review.taskview", { id });
      expect(view.comments.rows).toContainEqual(expect.objectContaining({ location: `evidence:${evidenceId}` }));
    } finally {
      await server.close();
    }
    const listed = tk<{ comments: { location: string }[] }>(repo, ["comments", id]);
    expect(listed.comments.map((c) => c.location)).toContain(`evidence:${evidenceId}`);
  });
});

describe("artifact view: docs as documents, evidence as an artifact (09-08)", () => {
  it("renderDocBlocks: one sanitized HTML block per docBlocks range", () => {
    const blocks = renderDocBlocks("# Plan\n\nstep one\nstep two\n\n[x](javascript:alert(1)) <b>raw</b>\n");
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toEqual({ line: 1, endLine: 1, html: "<h1>Plan</h1>" });
    expect(blocks[1]).toMatchObject({ line: 3, endLine: 4 });
    expect(blocks[2]!.html).not.toContain("javascript:");
    expect(blocks[2]!.html).toContain("&lt;b&gt;");
    expect(blocks[2]!.html).not.toContain("<b>");
  });

  it("renderDocBlocks scrubs entity-encoded, mixed-case, whitespace and data: targets; keeps safe ones", () => {
    const html = renderDocBlocks("[a](&#106;avascript:1) [b](JaVaScRiPt:x) ![c](data:image/svg+xml,x) [d](https://ok.example/x?q=1&r=2) [e](./rel.md) [f](#top) [g](mailto:a@b.c) [h](other/path.md)")
      .map((b) => b.html).join("");
    expect(html.toLowerCase()).not.toContain("javascript");
    expect(html).not.toContain("data:");
    for (const ok of ['href="https://ok.example/x?q=1&amp;r=2"', 'href="./rel.md"', 'href="#top"', 'href="mailto:a@b.c"', 'href="other/path.md"']) expect(html).toContain(ok);
  });

  it("review.file.read render=doc adds blocks for docs only; a block-range comment lands at path:line-endLine", async () => {
    const { repo, id, worktree } = fixture();
    Bun.spawnSync(["mkdir", "-p", join(worktree, "docs")]);
    writeFileSync(join(worktree, "docs", "task.md"), "# Plan\n\nstep one\nstep two\n");
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    try {
      const docBody = await val<{ contents: string; blocks?: { line: number; endLine: number; html: string }[] }>(server.url, "review.file.read", { id, path: "docs/task.md", render: "doc" });
      expect(docBody.contents).toContain("# Plan");
      expect(docBody.blocks).toEqual([{ line: 1, endLine: 1, html: "<h1>Plan</h1>" }, { line: 3, endLine: 4, html: "<p>step one\nstep two</p>" }]);
      const code = await val<{ contents: string; blocks?: unknown }>(server.url, "review.file.read", { id, path: "src/a.ts", render: "doc" });
      expect(code.contents).toContain("export const a = 2");
      expect(code.blocks).toBeUndefined();
      expect((await call(server.url, "review.file.read", { id, path: "../escape.md", render: "doc" })).error?.kind).toBe("escape");
      expect((await call(server.url, "review.file.read", { id, path: "nope.md", render: "doc" })).error?.kind).toBe("missing");

      const created = await call(server.url, "review.thread.create", { id, filePath: "docs/task.md", line: 3, endLine: 4, side: "new", body: "block note" });
      expect(created.ok).toBe(true);
    } finally {
      await server.close();
    }
    const listed = tk<{ comments: { location: string }[] }>(repo, ["comments", id]);
    expect(listed.comments.map((c) => c.location)).toContain("docs/task.md:3-4");
  });

});

describe("short worktree label (09-11)", () => {
  it("worktreeLabel: relative under root, .worktrees/ tail outside, else absolute; null stays null", () => {
    expect(worktreeLabel("/r/repo", "/r/repo/.worktrees/repo-tk-1")).toBe(".worktrees/repo-tk-1");
    expect(worktreeLabel("/r/repo", "/elsewhere/x/.worktrees/repo-tk-2")).toBe(".worktrees/repo-tk-2");
    expect(worktreeLabel("/r/repo", "/elsewhere/wt")).toBe("/elsewhere/wt");
    expect(worktreeLabel("/r/repo", "/r/repo")).toBe("/r/repo");
    expect(worktreeLabel("/r/repo", null)).toBeNull();
  });

  it("taskview workspace carries worktreeLabel (.worktrees/<repo>-<id>); worktree stays absolute; branchless is null", async () => {
    const { repo, id, bare, worktree } = fixture();
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    try {
      const view = await val<TaskView>(server.url, "review.taskview", { id });
      expect(view.workspace.worktreeLabel).toMatch(new RegExp(`^\\.worktrees/[^/]+-${id}$`));
      expect(view.workspace.worktree).toBe(worktree);
      expect(view.workspace.worktree!.startsWith("/")).toBe(true);
      const plain = await val<TaskView>(server.url, "review.taskview", { id: bare });
      expect(plain.workspace.worktreeLabel).toBeNull();
    } finally {
      await server.close();
    }
  });

});

/* ------------------------------------------------------------------ */
/* 11-05: WORKSPC `workspace.commit` / `workspace.pr` verbs and `workspace.pr`.        */
/* ------------------------------------------------------------------ */

const FAKE_GH = join(import.meta.dir, "../../cli/test/fixtures/gh");
const GH_ENV_KEYS = ["TK_GH", "FAKE_GH_DIR", "FAKE_GH_LOG", "FAKE_GH_FAIL"] as const;

/** fixture() + repo-local commit identity (no gpg), a bare `origin`, and the fake gh copied into a temp bin. */
function prFixture(): ReturnType<typeof fixture> & { readonly gh: string; readonly ghDir: string; readonly log: string } {
  const base = fixture();
  git(base.repo, "config", "user.name", "test");
  git(base.repo, "config", "user.email", "test@example.com");
  git(base.repo, "config", "commit.gpgsign", "false");
  const side = realpathSync(mkdtempSync(join(tmpdir(), "tk-web-gh-")));
  dirs.push(side);
  const origin = join(side, "origin.git");
  git(side, "init", "-q", "--bare", origin);
  git(base.repo, "remote", "add", "origin", origin);
  git(base.repo, "push", "-q", "origin", "main");
  // The server runs in-process and spawns gh through bunRunner, which does not forward later
  // process.env edits — so the FAKE_GH_* settings are baked into a wrapper around the fixture copy.
  const ghDir = join(side, "gh-state");
  mkdirSync(ghDir);
  const log = join(side, "gh.log");
  const real = join(side, "gh-fixture");
  writeFileSync(real, readFileSync(FAKE_GH));
  chmodSync(real, 0o755);
  const gh = join(side, "gh");
  writeFileSync(gh, `#!/bin/sh\nFAKE_GH_DIR='${ghDir}' FAKE_GH_LOG='${log}' exec '${real}' "$@"\n`);
  chmodSync(gh, 0o755);
  return { ...base, gh, ghDir, log };
}

function gitOut(directory: string, ...args: readonly string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" });
  return new TextDecoder().decode(result.stdout).trim();
}

describe("WORKSPC actions (11-05)", () => {
  const saved: Partial<Record<(typeof GH_ENV_KEYS)[number], string | undefined>> = {};
  beforeEach(() => { for (const key of GH_ENV_KEYS) saved[key] = process.env[key]; });
  afterEach(() => { for (const key of GH_ENV_KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } });

  it("workspace.commit commits tracked changes only, clears dirty; empty message and no worktree refuse", async () => {
    const { repo, id, bare, worktree } = prFixture();
    writeFileSync(join(worktree, "loose.txt"), "untracked\n");
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    try {
      const before = await val<TaskView & { workspace: { pr: unknown } }>(server.url, "review.taskview", { id });
      expect(before.workspace.pr).toBeNull();
      expect(before.workspace.dirty).toBe(2);

      const empty = await call(server.url, "workspace.commit", { id, message: "" });
      expect(empty.ok).toBe(false);
      expect(empty.error!.message).toContain("commit message is empty");

      const body = await val<{ sha: string }>(server.url, "workspace.commit", { id, message: "web: commit" });
      expect(body.sha).toBe(gitOut(worktree, "rev-parse", "HEAD"));
      expect(gitOut(worktree, "log", "-1", "--format=%s")).toBe("web: commit");
      expect(gitOut(worktree, "show", "--name-only", "--format=", "HEAD")).toBe("src/a.ts");
      expect(gitOut(worktree, "status", "--porcelain")).toBe("?? loose.txt");
      const after = await val<TaskView>(server.url, "review.taskview", { id });
      expect(after.workspace.dirty).toBe(1);

      const noTree = await call(server.url, "workspace.commit", { id: bare, message: "x" });
      expect(noTree.ok).toBe(false);
      expect(noTree.error!.message).toContain(`no worktree for ${bare}`);
    } finally {
      await server.close();
    }
  });

  it("a clean worktree commit yields dirty 0", async () => {
    const { repo, id, worktree } = prFixture();
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    try {
      expect((await call(server.url, "workspace.commit", { id, message: "web: commit" })).ok).toBe(true);
      expect(gitOut(worktree, "log", "-1", "--format=%s")).toBe("web: commit");
      const after = await val<TaskView>(server.url, "review.taskview", { id });
      expect(after.workspace.dirty).toBe(0);
    } finally {
      await server.close();
    }
  });

  it("workspace.pr creates once through the fake gh, then refreshes; a missing gh is refused", async () => {
    const { repo, id, gh, log } = prFixture();
    process.env["TK_GH"] = gh;
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    try {
      const first = await val<unknown>(server.url, "workspace.pr", { id });
      expect(first).toEqual({ op: "create", pr: { number: 7, state: "open", url: "https://github.com/acme/app/pull/7" } });
      const view = await val<{ workspace: { pr: { number: number; state: string; url: string } | null } }>(server.url, "review.taskview", { id });
      expect(view.workspace.pr?.number).toBe(7);
      expect((await val<{ op: string }>(server.url, "workspace.pr", { id })).op).toBe("refresh");
      const lines = readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("pr create"));
      expect(lines).toHaveLength(1);

      process.env["TK_GH"] = "/nonexistent/gh";
      const missing = await call(server.url, "workspace.pr", { id });
      expect(missing.ok).toBe(false);
      expect(missing.error!.message).toContain("gh not found");
    } finally {
      await server.close();
    }
  });

});

describe("evidence list and verdict (R79–R88, R92)", () => {
  it("a task without evidence has an empty evidence list in the taskview payload", async () => {
    const { repo, bare } = fixture();
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    try {
      const view = await val<TaskView>(server.url, "review.taskview", { id: bare });
      expect(view.evidence).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("a verdict is the existing status write: issue.update {status} moves ready-to-review to approved / rejected", async () => {
    const { repo, id } = fixture();
    tk(repo, ["finish", id, "--session", "s1"]);
    const server = await startWebServer({ appDist: null, root: repo, port: 0 });
    try {
      const status = async (): Promise<string | undefined> =>
        (await val<{ issues: { id: string; status: string }[] }>(server.url, "board.get", {})).issues.find((issue) => issue.id === id)?.status;
      expect(await status()).toBe("ready-to-review");
      expect((await call(server.url, "issue.update", { id, status: "approved" })).ok).toBe(true);
      expect(await status()).toBe("approved");
      expect((await call(server.url, "issue.update", { id, status: "rejected" })).ok).toBe(true);
      expect(await status()).toBe("rejected");
    } finally {
      await server.close();
    }
  });
});
