import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const workspaces: string[] = [];
function workspace(): string { const value = mkdtempSync(join(tmpdir(), "tk-cli-")); workspaces.push(value); return value; }
function run(directory: string, args: readonly string[], input?: string, env?: Record<string, string>): { readonly stdout: string; readonly stderr: string; readonly status: number } { const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args], { stdin: input === undefined ? undefined : new TextEncoder().encode(input), stdout: "pipe", stderr: "pipe", env: env === undefined ? undefined : { ...process.env, ...env } }); return { stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr), status: result.exitCode }; }
function json<T>(directory: string, args: readonly string[], input?: string): T { const result = run(directory, [...args, "--json"], input); expect(result.status, result.stderr).toBe(0); return JSON.parse(result.stdout) as T; }
afterEach(() => { while (workspaces.length) rmSync(workspaces.pop()!, { recursive: true, force: true }); });

// Regression: buffered stdout loses the tail beyond ~64 KiB when the process
// exits with stdout still a pipe (oven-sh/bun#28145). Large JSON payloads
// must survive a real pipe with a slow consumer, which spawnSync pipes do
// not exercise — they drain faster than the writer fills. The per-chunk
// delay is a real wall-clock pause on purpose: the condition under test is
// kernel pipe backpressure, which fake timers cannot simulate.
it("emits large JSON intact through a pipe with a slow reader", async () => {
  const directory = workspace();
  json(directory, ["init"]);
  const records = Array.from({ length: 60 }, (_, index) => ({ _type: "issue", id: `demo-${index}`, title: `issue ${index}`, description: "d".repeat(2000), status: "open", priority: 2, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" }));
  const imported = run(directory, ["import", "--json"], records.map((record) => JSON.stringify(record)).join("\n"));
  expect(imported.status, imported.stderr).toBe(0);
  expect(JSON.parse(imported.stdout)).toEqual({ imported: 60, sprints: 0 });
  const child = Bun.spawn([process.execPath, executable, "-C", directory, "list", "--json"], { stdout: "pipe", stderr: "pipe" });
  const chunks: Uint8Array[] = [];
  const reader = child.stdout.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value!);
    await Bun.sleep(5);
  }
  const parsed = JSON.parse(new TextDecoder().decode(await new Blob(chunks).arrayBuffer())) as readonly unknown[];
  expect(parsed).toHaveLength(60);
  expect(child.exitCode).toBe(0);
});

describe("tk executable", () => {
  it("supports conductor list, show, comment and close paths", () => { const directory = workspace(); json(directory, ["init", "--prefix", "tk"]); const epic = json<{ id: string }>(directory, ["create", "epic", "--type", "epic"]); const child = json<{ id: string }>(directory, ["create", "child", "--parent", epic.id]); expect(json<readonly { id: string }[]>(directory, ["list", "--parent", epic.id])).toHaveLength(1); expect(json<readonly { id: string }[]>(directory, ["show", child.id])[0]!.id).toBe(child.id); expect(json<{ comments: readonly { text: string }[] }>(directory, ["comment", child.id, "--body", "note"]).comments[0]!.text).toBe("note"); expect(json<{ status: string }>(directory, ["close", child.id]).status).toBe("closed"); });
  it("supports tuicr workspace, comments, dependencies, lifecycle and edits", () => { const directory = workspace(); json(directory, ["init"]); const first = json<{ id: string }>(directory, ["create", "first"]); const second = json<{ id: string }>(directory, ["create", "second"]); expect(json<{ workspace: string }>(directory, ["where"]).workspace).toBe(directory); expect(json<readonly { id: string }[]>(directory, ["show", second.id])[0]!.id).toBe(second.id); json(directory, ["comment", second.id, "--stdin"], "stdin note"); expect(json<readonly { comments: readonly { text: string }[] }[]>(directory, ["show", second.id])[0]!.comments[0]!.text).toBe("stdin note"); expect(json<readonly { id: string }[]>(directory, ["list"])).toHaveLength(2); json(directory, ["dep", second.id, "add", first.id]); expect(json<readonly { id: string }[]>(directory, ["dep", second.id, "list"])[0]!.id).toBe(first.id); json(directory, ["dep", second.id, "remove", first.id]); json(directory, ["dep", second.id, "relate", first.id]); json(directory, ["dep", second.id, "unrelate", first.id]); expect(json<{ status: string }>(directory, ["set-state", second.id, "in_progress"]).status).toBe("in_progress"); expect(json<{ title: string; description: string }>(directory, ["update", second.id, "--title", "edited", "--body", "body"]).title).toBe("edited"); expect(json<{ status: string }>(directory, ["close", second.id]).status).toBe("closed"); expect(json<{ status: string }>(directory, ["reopen", second.id]).status).toBe("open"); });
  it("creates from title flag without positional while keeping positional title", () => { const directory = workspace(); json(directory, ["init"]); expect(json<{ title: string }>(directory, ["create", "--title", "flag title"]).title).toBe("flag title"); expect(json<{ title: string }>(directory, ["create", "positional title"]).title).toBe("positional title"); });
  it("classifies argument-parser failures with JSON error envelope", () => { const directory = workspace(); const result = run(directory, ["create", "--title", "--json"]); expect(result.status).not.toBe(0); expect(JSON.parse(result.stderr)).toEqual({ error: { kind: "parse", message: "--title requires value" } }); });
  it("blocks writes in readonly mode with JSON error envelope", () => { const directory = workspace(); json(directory, ["init"]); const result = run(directory, ["create", "blocked", "--readonly", "--json"]); expect(result.status).not.toBe(0); expect(JSON.parse(result.stderr)).toEqual({ error: { kind: "readonly", message: "readonly mode blocks writes" } }); });

  it("readonly queries require current schema and never migrate", () => { const directory = workspace(); json(directory, ["init"]); expect(json<readonly unknown[]>(directory, ["list", "--readonly"])).toEqual([]); const result = run(directory, ["list", "--readonly"]); expect(result.status).toBe(0); });

  it("exports JSON array with --json and JSONL only to stdout otherwise", () => { const directory = workspace(); json(directory, ["init"]); const created = json<{ id: string }>(directory, ["create", "wire"]); const exported = json<readonly Record<string, unknown>[]>(directory, ["export"]); expect(exported).toHaveLength(1); expect(exported[0]!["id"]).toBe(created.id); const plain = run(directory, ["export"]); expect(plain.status, plain.stderr).toBe(0); expect(plain.stdout.trim()).toBe(JSON.stringify(exported[0])); expect(run(directory, ["migrate", "--json"]).status).not.toBe(0); });

  it("imports JSONL from stdin and returns only imported count", () => { const source = workspace(); const target = workspace(); json(source, ["init"]); json(source, ["create", "stdin wire"]); const input = run(source, ["export"]).stdout; json(target, ["init"]); expect(json<{ imported: number; sprints: number }>(target, ["import"], input)).toEqual({ imported: 1, sprints: 0 }); expect(json<readonly Record<string, unknown>[]>(target, ["export"])).toHaveLength(1); });

  it("round-trips complete wire records and rolls back invalid nested input", () => { const source = workspace(); const target = workspace(); json(source, ["init"]); const created = json<{ id: string }>(source, ["create", "wire"]); const wire = json<readonly Record<string, unknown>[]>(source, ["export"])[0]!; wire["future_top"] = { keep: true }; (wire["dependencies"] as Record<string, unknown>[]).push({ issue_id: created.id, depends_on_id: "external:other:cap", type: "blocks", created_at: wire["created_at"], created_by: "actor", metadata: { nested: [1] }, future_edge: "yes" }); wire["dependency_count"] = 1; (wire["comments"] as Record<string, unknown>[]).push({ id: "external-comment", issue_id: created.id, author: "actor", text: "hi", created_at: wire["created_at"], future_comment: "yes" }); wire["comment_count"] = 1; json(target, ["init"]); expect(json<{ imported: number }>(target, ["import"], JSON.stringify(wire)).imported).toBe(1); expect(json<readonly Record<string, unknown>[]>(target, ["export"])[0]).toMatchObject(wire); const invalid = { ...wire, id: "tk-invalid", dependencies: [{ ...(wire["dependencies"] as Record<string, unknown>[])[0]!, created_at: "nope" }] }; const failed = run(target, ["import", "--json"], JSON.stringify(invalid)); expect(failed.status).not.toBe(0); expect(JSON.parse(failed.stderr).error.message).toMatch(/import line 1 field/); expect(json<readonly unknown[]>(target, ["list"])).toHaveLength(1); });

  it("imports JSONL from a redirected file, not only a pipe", () => {
    const directory = workspace();
    json(directory, ["init", "--prefix", "demo"]);
    const file = join(directory, "source.jsonl");
    writeFileSync(file, `${JSON.stringify({ _type: "issue", id: "demo-1", title: "redirected", status: "open", priority: 2, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" })}\n`);
    const result = Bun.spawnSync([process.execPath, executable, "-C", directory, "import", "--json"], { stdin: Bun.file(file), stdout: "pipe", stderr: "pipe" });
    expect(new TextDecoder().decode(result.stdout).trim()).toBe(JSON.stringify({ imported: 1, sprints: 0 }));
    expect(json<readonly unknown[]>(directory, ["list"])).toHaveLength(1);
  });

  it("imports beads records that list a child before its parent", () => {
    const directory = workspace();
    json(directory, ["init", "--prefix", "demo"]);
    const at = "2026-01-01T00:00:00Z";
    const input = [
      JSON.stringify({ _type: "issue", id: "demo-2", title: "child", status: "open", priority: 2, parent: "demo-1", created_at: at, updated_at: at }),
      JSON.stringify({ _type: "issue", id: "demo-1", title: "parent", status: "open", priority: 2, created_at: at, updated_at: at }),
    ].join("\n");
    expect(json<{ imported: number; sprints: number }>(directory, ["import"], input)).toEqual({ imported: 2, sprints: 0 });
    expect(json<readonly Record<string, unknown>[]>(directory, ["show", "demo-2"])[0]!["parent"]).toBe("demo-1");
  });

  it("starts a sprint, scopes lists to it, and enforces the single-active invariant on restart", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const first = json<{ id: string }>(directory, ["create", "in focus"]);
    const backlogged = json<{ id: string }>(directory, ["create", "not in focus"]);
    const started = json<{ sprint: { id: string }; closed: unknown[]; moved: string[] }>(directory, ["sprint", "start", "Week 34"]);
    expect(started.sprint.id).toBe("week-34");
    expect(started.closed).toEqual([]);
    json(directory, ["sprint", "add", first.id]);
    expect(json<readonly { id: string }[]>(directory, ["list", "--sprint", "active"]).map((issue) => issue.id)).toEqual([first.id]);
    expect(json<readonly { id: string }[]>(directory, ["list", "--sprint", "week-34"])).toHaveLength(1);
    expect(json<readonly { id: string }[]>(directory, ["list", "--sprint", "backlog"]).map((issue) => issue.id)).toEqual([backlogged.id]);
    expect(json<readonly { id: string }[]>(directory, ["list"])).toHaveLength(2);
    // Restart closes the previous focus; without --carry its issues return to the backlog.
    const restarted = json<{ sprint: { id: string }; closed: readonly { id: string }[]; moved: string[] }>(directory, ["sprint", "start", "week-35"]);
    expect(restarted.closed.map((sprint) => sprint.id)).toEqual(["week-34"]);
    expect(restarted.closed[0]).toMatchObject({ status: "completed" });
    expect(json<readonly { id: string; sprint: string | null }[]>(directory, ["list"]).find((issue) => issue.id === first.id)?.sprint).toBeNull();
    expect(json<readonly { id: string }[]>(directory, ["sprint", "list"])).toHaveLength(2);
    expect(json<readonly { id: string; status: string }[]>(directory, ["sprint", "list"]).filter((sprint) => sprint.status === "active")).toHaveLength(1);
  });

  it("carries unfinished issues into the next sprint with --carry and drops them to backlog on close", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const carried = json<{ id: string }>(directory, ["create", "carried"]);
    json(directory, ["sprint", "start", "one", "--carry"]);
    json(directory, ["sprint", "add", carried.id]);
    const next = json<{ sprint: { id: string }; moved: string[] }>(directory, ["sprint", "start", "two", "--carry"]);
    expect(next.moved).toEqual([carried.id]);
    expect(json<readonly { id: string; sprint: string | null }[]>(directory, ["list"]).find((issue) => issue.id === carried.id)?.sprint).toBe("two");
    const closed = json<{ sprint: { id: string; status: string }; moved: string[] }>(directory, ["sprint", "close"]);
    expect(closed.sprint).toMatchObject({ id: "two", status: "completed" });
    expect(closed.moved).toEqual([carried.id]);
    expect(json<readonly { id: string; sprint: string | null }[]>(directory, ["list"]).find((issue) => issue.id === carried.id)?.sprint).toBeNull();
    expect(json<readonly { id: string }[]>(directory, ["list", "--sprint", "active"])).toEqual([]);
  });

  it("moves an issue between named sprints and rejects unknown sprints", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const issue = json<{ id: string }>(directory, ["create", "shuttling"]);
    json(directory, ["sprint", "start", "alpha"]);
    json(directory, ["sprint", "add", issue.id]);
    json(directory, ["sprint", "start", "beta"]);
    json(directory, ["sprint", "move", issue.id, "beta"]);
    expect(json<readonly { id: string; sprint: string | null }[]>(directory, ["list"]).find((row) => row.id === issue.id)?.sprint).toBe("beta");
    const missing = run(directory, ["sprint", "move", issue.id, "gamma", "--json"]);
    expect(missing.status).not.toBe(0);
  });

  it("archives hides from default views and unarchive restores the prior status", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const openIssue = json<{ id: string }>(directory, ["create", "iceboxed later"]);
    const closedIssue = json<{ id: string }>(directory, ["create", "closed then iceboxed"]);
    json(directory, ["close", closedIssue.id]);
    json(directory, ["archive", openIssue.id]);
    json(directory, ["archive", closedIssue.id]);
    expect(json<readonly { id: string }[]>(directory, ["list"])).toEqual([]);
    expect(json<readonly { id: string }[]>(directory, ["list", "--all"])).toHaveLength(2);
    expect(json<readonly { id: string }[]>(directory, ["list", "--archived"]).map((issue) => issue.id).sort()).toEqual([openIssue.id, closedIssue.id].sort());
    expect(json<readonly { id: string }[]>(directory, ["ready"])).toEqual([]);
    expect(json<readonly Record<string, unknown>[]>(directory, ["show", openIssue.id])[0]).toMatchObject({ status: "archived", metadata: { archivedFrom: "open" } });
    const restored = json<{ status: string }>(directory, ["unarchive", closedIssue.id]);
    expect(restored).toMatchObject({ status: "closed" });
    expect(json<readonly Record<string, unknown>[]>(directory, ["show", closedIssue.id])[0]!["metadata"]).not.toHaveProperty("archivedFrom");
  });

  it("round-trips sprints through export and import with issues keeping membership", () => {
    const source = workspace();
    const target = workspace();
    json(source, ["init"]);
    json(target, ["init"]);
    const issue = json<{ id: string }>(source, ["create", "sprinted"]);
    json(source, ["sprint", "start", "round-trip"]);
    json(source, ["sprint", "add", issue.id]);
    const input = run(source, ["export"]).stdout;
    const imported = json<{ imported: number; sprints: number }>(target, ["import"], input);
    expect(imported).toEqual({ imported: 1, sprints: 1 });
    const sprints = json<readonly { id: string; status: string }[]>(target, ["sprint", "list"]);
    expect(sprints).toMatchObject([{ id: "round-trip", status: "active" }]);
    expect(json<readonly { id: string; sprint: string | null }[]>(target, ["list", "--sprint", "active"])[0]).toMatchObject({ id: issue.id, sprint: "round-trip" });
  });

  it("preserves estimated_minutes across a beads import round trip", () => {
    const directory = workspace();
    json(directory, ["init", "--prefix", "demo"]);
    const at = "2026-01-01T00:00:00Z";
    json<{ imported: number }>(directory, ["import"], JSON.stringify({ _type: "issue", id: "demo-1", title: "rich", status: "open", priority: 2, estimated_minutes: 90, created_at: at, updated_at: at }));
    expect(json<readonly Record<string, unknown>[]>(directory, ["show", "demo-1"])[0]!["estimated_minutes"]).toBe(90);
  });

  it("migrates a beads workspace from issues.jsonl without touching the source", () => {
    const directory = workspace();
    const beads = join(directory, ".beads");
    mkdirSync(beads, { recursive: true });
    writeFileSync(join(beads, "metadata.json"), JSON.stringify({ backend: "dolt" }));
    const at = "2026-01-01T00:00:00Z";
    writeFileSync(join(beads, "issues.jsonl"), [
      JSON.stringify({ _type: "issue", id: "demo-2", title: "child", status: "open", priority: 2, parent: "demo-1", estimated_minutes: 30, created_at: at, updated_at: at }),
      JSON.stringify({ _type: "issue", id: "demo-1", title: "parent", status: "open", priority: 2, created_at: at, updated_at: at }),
      JSON.stringify({ _type: "memory", key: "k", value: "v" }),
    ].join("\n") + "\n");
    const report = json<Record<string, unknown>>(directory, ["migrate", "--source", "jsonl", "--prefix", "demo"]);
    expect(report).toMatchObject({ migrated: true, source: "jsonl", read: 3, imported: 2 });
    expect(report["carried"]).toEqual([{ line: 3, type: "memory" }]);
    // The beads workspace must survive migration so bd keeps working.
    expect(json<readonly Record<string, unknown>[]>(directory, ["show", "demo-2"])[0]).toMatchObject({ parent: "demo-1", estimated_minutes: 30 });
    expect(run(directory, ["where", "--json"]).status).toBe(0);
  });

  it("adopts the beads prefix so migrated and new issues share one ID space", () => {
    const directory = workspace();
    const beads = join(directory, ".beads");
    mkdirSync(beads, { recursive: true });
    const at = "2026-01-01T00:00:00Z";
    writeFileSync(join(beads, "issues.jsonl"), `${JSON.stringify({ _type: "issue", id: "proj-9xy", title: "migrated", status: "open", priority: 2, created_at: at, updated_at: at })}\n`);
    expect(json<Record<string, unknown>>(directory, ["migrate", "--source", "jsonl"])["prefix"]).toBe("proj");
    expect(json<Record<string, unknown>>(directory, ["where"])["prefix"]).toBe("proj");
    expect(String(json<Record<string, unknown>>(directory, ["create", "fresh"])["id"]).startsWith("proj-")).toBe(true);
  });

  it("honours --keep-prefix over the beads prefix", () => {
    const directory = workspace();
    json(directory, ["init", "--prefix", "mine"]);
    const beads = join(directory, ".beads");
    mkdirSync(beads, { recursive: true });
    const at = "2026-01-01T00:00:00Z";
    writeFileSync(join(beads, "issues.jsonl"), `${JSON.stringify({ _type: "issue", id: "proj-9xy", title: "migrated", status: "open", priority: 2, created_at: at, updated_at: at })}\n`);
    json(directory, ["migrate", "--source", "jsonl", "--keep-prefix"]);
    expect(json<Record<string, unknown>>(directory, ["where"])["prefix"]).toBe("mine");
  });

  it("creates no workspace at all when dry-running a beads-only checkout", () => {
    const directory = workspace();
    const beads = join(directory, ".beads");
    mkdirSync(beads, { recursive: true });
    const at = "2026-01-01T00:00:00Z";
    writeFileSync(join(beads, "issues.jsonl"), `${JSON.stringify({ _type: "issue", id: "proj-1", title: "dry", status: "open", priority: 2, created_at: at, updated_at: at })}\n`);
    expect(json<Record<string, unknown>>(directory, ["migrate", "--source", "jsonl", "--dry-run"])).toMatchObject({ dry_run: true, imported: 1 });
    expect(existsSync(join(directory, ".tasks"))).toBe(false);
  });

  it("reports a dry-run migration without writing", () => {
    const directory = workspace();
    json(directory, ["init", "--prefix", "demo"]);
    const beads = join(directory, ".beads");
    mkdirSync(beads, { recursive: true });
    const at = "2026-01-01T00:00:00Z";
    writeFileSync(join(beads, "issues.jsonl"), `${JSON.stringify({ _type: "issue", id: "demo-1", title: "dry", status: "open", priority: 2, created_at: at, updated_at: at })}\n`);
    expect(json<Record<string, unknown>>(directory, ["migrate", "--source", "jsonl", "--dry-run"])).toMatchObject({ migrated: false, dry_run: true, imported: 1 });
    expect(json<readonly unknown[]>(directory, ["list"])).toHaveLength(0);
  });

  it("skips already-migrated issues and re-runs idempotently", () => {
    const directory = workspace();
    const beads = join(directory, ".beads");
    mkdirSync(beads, { recursive: true });
    const at = "2026-01-01T00:00:00Z";
    writeFileSync(join(beads, "issues.jsonl"), `${JSON.stringify({ _type: "issue", id: "demo-1", title: "once", status: "open", priority: 2, created_at: at, updated_at: at })}\n`);
    json(directory, ["migrate", "--source", "jsonl", "--prefix", "demo"]);
    expect(json<Record<string, unknown>>(directory, ["migrate", "--source", "jsonl"])).toMatchObject({ imported: 0, skipped: ["demo-1"] });
    expect(json<readonly unknown[]>(directory, ["list"])).toHaveLength(1);
  });

  it("refuses an empty issues.jsonl instead of reporting a successful empty migration", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const beads = join(directory, ".beads");
    mkdirSync(beads, { recursive: true });
    writeFileSync(join(beads, "issues.jsonl"), "");
    const result = run(directory, ["migrate", "--source", "jsonl", "--json"]);
    expect(result.status).not.toBe(0);
    expect(JSON.parse(result.stderr).error.message).toContain("missing or empty");
  });

  it("points at migrate when only a beads workspace exists", () => {
    const directory = workspace();
    mkdirSync(join(directory, ".beads"), { recursive: true });
    const result = run(directory, ["list", "--json"]);
    expect(result.status).not.toBe(0);
    expect(JSON.parse(result.stderr).error.message).toContain("tk migrate");
  });

  it("never escapes the repository into an unrelated parent workspace", () => {
    // An unbounded upward walk reaches $HOME, where a stray .tasks/ would
    // silently capture every repository on the machine.
    const outer = workspace();
    mkdirSync(join(outer, ".tasks"), { recursive: true });
    const inner = join(outer, "repo");
    mkdirSync(join(inner, ".git"), { recursive: true });
    const result = run(inner, ["list", "--json"]);
    expect(result.status).not.toBe(0);
    expect(JSON.parse(result.stderr).error.message.toLowerCase()).toContain("run tk init");
  });

  it("still finds a workspace at the repository root from a nested directory", () => {
    const directory = workspace();
    mkdirSync(join(directory, ".git"), { recursive: true });
    json(directory, ["init", "--prefix", "demo"]);
    const nested = join(directory, "packages", "deep");
    mkdirSync(nested, { recursive: true });
    expect(json<Record<string, unknown>>(nested, ["where"])["workspace"]).toBe(directory);
  });

  it("supports exact tuicr dep, label, update and where JSON contracts", () => {
    const directory = workspace();
    json(directory, ["init", "--prefix", "tuicr"]);
    const blocker = json<{ id: string }>(directory, ["create", "blocker", "--type", "bug"]);
    const blocked = json<{ id: string }>(directory, ["create", "blocked", "--type", "task", "--parent", blocker.id]);
    json(directory, ["dep", "add", blocked.id, blocker.id]);
    const down = json<readonly Record<string, unknown>[]>(directory, ["dep", "list", blocked.id]);
    expect(down[0]).toEqual({ id: blocker.id, title: "blocker", status: "open", issue_type: "bug", dependency_type: "blocks" });
    const up = json<readonly Record<string, unknown>[]>(directory, ["dep", "list", blocker.id, "--direction=up"]);
    expect(up).toContainEqual({ id: blocked.id, title: "blocked", status: "open", issue_type: "task", dependency_type: "blocks" });
    expect(up).toContainEqual({ id: blocked.id, title: "blocked", status: "open", issue_type: "task", dependency_type: "parent-child" });
    json(directory, ["dep", "remove", blocked.id, blocker.id]);
    json(directory, ["dep", "relate", blocked.id, blocker.id]);
    expect(json<readonly Record<string, unknown>[]>(directory, ["dep", "list", blocked.id])[0]!["dependency_type"]).toBe("relates-to");
    json(directory, ["dep", "unrelate", blocked.id, blocker.id]);
    json(directory, ["label", "add", blocked.id, "red"]);
    json(directory, ["label", "remove", blocked.id, "red"]);
    const updated = json<Record<string, unknown>>(directory, ["update", blocked.id, "--add-label", "keep", "--remove-label", "red", "--set-metadata", "count=2", "--unset-metadata", "missing", "--assignee", "", "--parent", "", "--external-ref", ""]);
    expect(updated["labels"]).toEqual(["keep"]); expect(updated["metadata"]).toEqual({ count: 2 }); expect(updated["assignee"]).toBeNull(); expect(updated["parent"]).toBeNull(); expect(updated["external_ref"]).toBeNull(); expect(updated).toHaveProperty("estimated_minutes"); expect(updated).not.toHaveProperty("estimate");
    expect(json<Record<string, unknown>>(directory, ["where"])).toMatchObject({ path: join(directory, ".tasks"), prefix: "tuicr", backend: "file", database_path: join(directory, ".tasks"), schema_version: 1 });
    expect(json<Record<string, unknown>>(directory, ["close", blocked.id, "--reason", "done"])["notes"]).toContain("done");
  });

  it("defaults a fresh init to the file backend with no CLI flag involved", () => {
    const directory = workspace();
    json(directory, ["init"]);
    expect(JSON.parse(readFileSync(join(directory, ".tasks", "config.json"), "utf8"))).toEqual({ prefix: "tk", storage: { backend: "file" } });
    expect(json<Record<string, unknown>>(directory, ["where"])["backend"]).toBe("file");
    const created = json<{ id: string }>(directory, ["create", "file backend issue"]);
    expect(existsSync(join(directory, ".tasks", "issues", `${created.id}.json`))).toBe(true);
  });

  it("honors an explicit sqlite backend set in .tasks/config.json", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const configPath = join(directory, ".tasks", "config.json");
    writeFileSync(configPath, JSON.stringify({ prefix: "tk", storage: { backend: "sqlite" } }));
    expect(json<Record<string, unknown>>(directory, ["where"])["backend"]).toBe("sqlite");
    json(directory, ["create", "sqlite backend issue"]);
    expect(existsSync(join(directory, ".tasks", "tasks.db"))).toBe(true);
  });

  it("rejects an unknown backend in config.json rather than silently defaulting", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const configPath = join(directory, ".tasks", "config.json");
    writeFileSync(configPath, JSON.stringify({ prefix: "tk", storage: { backend: "mongodb" } }));
    const result = run(directory, ["list", "--json"]);
    expect(result.status).not.toBe(0);
  });

  it("writes the sqlite backend chosen via tk init --backend, without any workspace pre-existing", () => {
    const directory = workspace();
    const init = json<Record<string, unknown>>(directory, ["init", "--backend", "sqlite", "--filename", "custom.db"]);
    expect(init["backend"]).toBe("sqlite");
    expect(JSON.parse(readFileSync(join(directory, ".tasks", "config.json"), "utf8"))).toEqual({ prefix: "tk", storage: { backend: "sqlite", filename: "custom.db" } });
    expect(existsSync(join(directory, ".tasks", "custom.db"))).toBe(true);
  });

  it("rejects an unknown tk init --backend value without writing a workspace", () => {
    const directory = workspace();
    const result = run(directory, ["init", "--backend", "mongodb", "--json"]);
    expect(result.status).not.toBe(0);
    expect(existsSync(join(directory, ".tasks"))).toBe(false);
  });

  it("rejects --filename without --backend sqlite", () => {
    const directory = workspace();
    const result = run(directory, ["init", "--filename", "x.db", "--json"]);
    expect(result.status).not.toBe(0);
    expect(existsSync(join(directory, ".tasks"))).toBe(false);
  });

  it("prints dedicated init help via --help and via 'tk help init' without touching the filesystem", () => {
    const directory = workspace();
    const flagHelp = run(directory, ["init", "--help"]);
    expect(flagHelp.status).toBe(0);
    expect(flagHelp.stdout).toContain("tk init");
    expect(flagHelp.stdout).toContain("--backend");
    expect(flagHelp.stdout).toContain("--url-env");
    expect(existsSync(join(directory, ".tasks"))).toBe(false);
    const commandHelp = run(directory, ["help", "init"]);
    expect(commandHelp.status).toBe(0);
    expect(commandHelp.stdout).toBe(flagHelp.stdout);
    expect(existsSync(join(directory, ".tasks"))).toBe(false);
  });

  it("round-trips export/import losslessly across backends: sqlite -> file -> sqlite", () => {
    const sqliteSource = workspace();
    json(sqliteSource, ["init", "--backend", "sqlite"]);
    json(sqliteSource, ["create", "issue one", "--labels", "bug,urgent", "-p", "1"]);
    const two = json<{ id: string }>(sqliteSource, ["create", "issue two"]);
    const blocker = json<{ id: string }>(sqliteSource, ["create", "blocker for two"]);
    json(sqliteSource, ["comment", two.id, "a comment on issue two"]);
    json(sqliteSource, ["dep", two.id, "add", blocker.id]);
    const sourceExport = run(sqliteSource, ["export"]);
    expect(sourceExport.status, sourceExport.stderr).toBe(0);
    const sortedIds = (jsonl: string): readonly string[] => jsonl.trim().split("\n").map((line) => (JSON.parse(line) as { id: string }).id).sort();

    const fileTarget = workspace();
    json(fileTarget, ["init", "--backend", "file"]);
    const intoFile = json<{ imported: number }>(fileTarget, ["import"], sourceExport.stdout);
    expect(intoFile.imported).toBe(3);
    const fileExport = run(fileTarget, ["export"]);
    expect(fileExport.status, fileExport.stderr).toBe(0);
    expect(sortedIds(fileExport.stdout)).toEqual(sortedIds(sourceExport.stdout));
    // Every field, not just IDs, must survive the sqlite -> file hop.
    expect(JSON.parse(fileExport.stdout.trim().split("\n").find((line) => (JSON.parse(line) as { id: string }).id === two.id)!)).toMatchObject({
      id: two.id, dependency_count: 1, comment_count: 1,
      dependencies: [expect.objectContaining({ depends_on_id: blocker.id, type: "blocks" })],
      comments: [expect.objectContaining({ text: "a comment on issue two" })],
    });
    // The dependency's target side (dependent_count) must also survive — the file backend has
    // no cross-issue index and must recompute this on every read, not just carry it over.
    expect(JSON.parse(fileExport.stdout.trim().split("\n").find((line) => (JSON.parse(line) as { id: string }).id === blocker.id)!)).toMatchObject({ id: blocker.id, dependent_count: 1 });

    const sqliteTarget = workspace();
    json(sqliteTarget, ["init", "--backend", "sqlite"]);
    json<{ imported: number }>(sqliteTarget, ["import"], fileExport.stdout);
    // Re-importing the same export must be idempotent, not duplicate issues.
    const repeat = json<{ imported: number }>(sqliteTarget, ["import"], fileExport.stdout);
    expect(repeat.imported).toBe(3);
    const roundTripExport = run(sqliteTarget, ["export"]);
    expect(roundTripExport.status, roundTripExport.stderr).toBe(0);
    expect(sortedIds(roundTripExport.stdout)).toEqual(sortedIds(sourceExport.stdout));
  });

  it("switch-backend moves data to a new backend, flips config.json, and rejects switching to the current backend again", () => {
    const directory = workspace();
    json(directory, ["init", "--backend", "file"]);
    json(directory, ["create", "issue one"]);
    const two = json<{ id: string }>(directory, ["create", "issue two"]);
    const blocker = json<{ id: string }>(directory, ["create", "blocker for two"]);
    json(directory, ["dep", two.id, "add", blocker.id]);
    const before = json<Array<Record<string, unknown>>>(directory, ["export"]).sort((a, b) => String(a["id"]).localeCompare(String(b["id"])));

    const dryRun = json<Record<string, unknown>>(directory, ["switch-backend", "sqlite", "--dry-run"]);
    expect(dryRun["dry_run"]).toBe(true);
    expect(dryRun["issues"]).toBe(3);
    expect(JSON.parse(readFileSync(join(directory, ".tasks", "config.json"), "utf8"))["storage"]).toEqual({ backend: "file" });
    expect(existsSync(join(directory, ".tasks", "tasks.db"))).toBe(false);

    const switched = json<Record<string, unknown>>(directory, ["switch-backend", "sqlite"]);
    expect(switched["from"]).toBe("file");
    expect(switched["to"]).toBe("sqlite");
    expect(switched["issues"]).toBe(3);
    expect(JSON.parse(readFileSync(join(directory, ".tasks", "config.json"), "utf8"))["storage"]).toEqual({ backend: "sqlite" });
    expect(existsSync(join(directory, ".tasks", "tasks.db"))).toBe(true);
    // The old file-backend data is left in place, never deleted by switch-backend.
    expect(existsSync(join(directory, ".tasks", "issues"))).toBe(true);

    const after = json<Array<Record<string, unknown>>>(directory, ["export"]).sort((a, b) => String(a["id"]).localeCompare(String(b["id"])));
    expect(after.map((issue) => ({ ...issue, updated_at: undefined }))).toEqual(before.map((issue) => ({ ...issue, updated_at: undefined })));

    const rejected = run(directory, ["switch-backend", "sqlite", "--json"]);
    expect(rejected.status).not.toBe(0);
  });

  it("stores a task branch and round-trips it through export", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const created = json<{ id: string; branch: string | null }>(directory, ["create", "branch work", "--branch", "feature/hunk"]);
    expect(created.branch).toBe("feature/hunk");
    const updated = json<{ branch: string | null }>(directory, ["update", created.id, "--branch", "feature/review"]);
    expect(updated.branch).toBe("feature/review");
    const target = workspace(); json(target, ["init"]);
    json<{ imported: number }>(target, ["import"], run(directory, ["export"]).stdout);
    expect(json<readonly { branch: string | null }[]>(target, ["show", created.id])[0]!.branch).toBe("feature/review");
  });

  it("tk hunk is gone; tk review is the only review door", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const created = json<{ id: string }>(directory, ["create", "review me"]);
    const gone = run(directory, ["hunk", created.id, "--json"]);
    expect(gone.status).not.toBe(0);
    expect(JSON.parse(gone.stderr).error.message).toBe("unknown command: hunk");
    const help = run(directory, ["help"]);
    expect(help.stdout).not.toContain("hunk <id>");
    expect(help.stdout).toContain("review [id…] [--web]");
  });
  it("renders epics first with priority-ordered children and dependency fan-out", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const epic = json<{ id: string }>(directory, ["create", "account work", "--type", "epic", "--priority", "3"]);
    const loose = json<{ id: string }>(directory, ["create", "loose work", "--priority", "0"]);
    const later = json<{ id: string }>(directory, ["create", "later child", "--parent", epic.id, "--priority", "2"]);
    const first = json<{ id: string }>(directory, ["create", "first child", "--parent", epic.id, "--priority", "0"]);
    const dependent = json<{ id: string }>(directory, ["create", "dependent", "--priority", "1"]);
    json(directory, ["dep", dependent.id, "add", first.id]);
    const tree = json<{ roots: Array<{ id: string; children: Array<{ id: string; via: string; children: Array<{ id: string }> }> }> }>(directory, ["tree"]);
    expect(tree.roots.map((node) => node.id)).toEqual([epic.id, loose.id]);
    expect(tree.roots[0]!.children.map((node) => node.id)).toEqual([first.id, later.id]);
    expect(tree.roots[0]!.children[0]!.children).toMatchObject([{ id: dependent.id, via: "blocks" }]);
    const human = run(directory, ["tree"]);
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toContain("▸");
  });

  it("hides closed tasks by default and keeps their epic progress", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const epic = json<{ id: string }>(directory, ["create", "release", "--type", "epic"]);
    const open = json<{ id: string }>(directory, ["create", "open child", "--parent", epic.id, "--priority", "0"]);
    const closed = json<{ id: string }>(directory, ["create", "closed child", "--parent", epic.id, "--priority", "1"]);
    json(directory, ["close", closed.id]);
    const standard = json<{ roots: Array<{ progress: { closed: number; total: number }; children: Array<{ id: string }> }> }>(directory, ["tree"]);
    expect(standard.roots[0]!.progress).toEqual({ closed: 1, total: 2 });
    expect(standard.roots[0]!.children.map((node) => node.id)).toEqual([open.id]);
    const all = json<{ roots: Array<{ children: Array<{ id: string }> }> }>(directory, ["tree", "--all"]);
    expect(all.roots[0]!.children.map((node) => node.id)).toEqual([open.id, closed.id]);
  });

  it("terminates cyclic dependencies and validates depth", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const first = json<{ id: string }>(directory, ["create", "first"]);
    const second = json<{ id: string }>(directory, ["create", "second"]);
    json(directory, ["dep", first.id, "add", second.id]);
    json(directory, ["dep", second.id, "add", first.id]);
    const result = run(directory, ["tree"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("↩ shown above");
    expect(run(directory, ["tree", "--depth", "0"]).status).not.toBe(0);
  });
  it("filters list/tree/lint through status shorthands and the review lifecycle", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const open = json<{ id: string }>(directory, ["create", "open work"]);
    const wip = json<{ id: string }>(directory, ["create", "wip work"]);
    json(directory, ["update", wip.id, "--status", "in_progress"]);
    const review = json<{ id: string }>(directory, ["create", "review work"]);
    json(directory, ["update", review.id, "--status", "ready-to-review"]);
    const approved = json<{ id: string }>(directory, ["create", "approved work"]);
    json(directory, ["update", approved.id, "--status", "approved"]);
    const rejected = json<{ id: string }>(directory, ["create", "rejected work"]);
    json(directory, ["update", rejected.id, "--status", "rejected"]);
    const closed = json<{ id: string }>(directory, ["create", "closed work"]);
    json(directory, ["close", closed.id]);
    const ids = (args: readonly string[]) => new Set(json<readonly { id: string }[]>(directory, args).map((issue) => issue.id));
    expect(ids(["list", "--open"])).toEqual(new Set([open.id]));
    expect(ids(["list", "--closed"])).toEqual(new Set([closed.id]));
    expect(ids(["list", "--all"])).toEqual(new Set([open.id, wip.id, review.id, approved.id, rejected.id, closed.id]));
    expect(ids(["list", "--ready-to-review"])).toEqual(new Set([review.id]));
    expect(ids(["list", "--approved"])).toEqual(new Set([approved.id]));
    expect(ids(["list", "--rejected"])).toEqual(new Set([rejected.id]));
    expect(ids(["list", "--status", "approved"])).toEqual(new Set([approved.id]));
    // Shorthands never combine with each other or with --status.
    expect(run(directory, ["list", "--open", "--closed", "--json"]).status).not.toBe(0);
    expect(run(directory, ["list", "--open", "--status", "open", "--json"]).status).not.toBe(0);
    // tree honors the same shorthand vocabulary.
    expect(json<{ roots: Array<{ id: string }> }>(directory, ["tree", "--ready-to-review"]).roots.map((node) => node.id)).toEqual([review.id]);
    expect(json<{ visible: number }>(directory, ["tree", "--all"]).visible).toBe(6);
    // lint defaults to open scope (missing-section tasks only); --all widens it.
    const openLint = json<readonly unknown[]>(directory, ["lint"]);
    const allLint = json<readonly { id: string }[]>(directory, ["lint", "--all"]);
    expect(allLint.length).toBeGreaterThanOrEqual(openLint.length);
    expect(allLint.length).toBeGreaterThanOrEqual(5);
    // New lifecycle statuses surface as built-ins and in stats.
    const statuses = json<readonly string[]>(directory, ["statuses"]);
    for (const status of ["ready-to-review", "approved", "rejected"]) expect(statuses).toContain(status);
    const stats = json<{ ready_to_review: number; approved: number; rejected: number }>(directory, ["stats"]);
    expect(stats).toMatchObject({ ready_to_review: 1, approved: 1, rejected: 1 });
  });
  it("renders --markdown for issue lists, singles, and non-issue commands", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const first = json<{ id: string }>(directory, ["create", "first md", "--type", "bug", "--priority", "1", "--labels", "mvp"]);
    const second = json<{ id: string }>(directory, ["create", "second md"]);
    json(directory, ["update", second.id, "--status", "in_progress"]);
    // Two issues: one `---` rule between `##` sections; fields carry wire data.
    const list = run(directory, ["list", "--markdown"]);
    expect(list.status).toBe(0);
    expect(list.stdout).toContain(`## ${first.id} — first md`);
    expect(list.stdout).toContain(`## ${second.id} — second md 🔄`);
    expect(list.stdout).toContain("**Status:** open · **Priority:** P1 · **Type:** bug");
    expect(list.stdout).toContain("#mvp");
    expect(list.stdout).toMatch(/^---$/m);
    expect(list.stdout).not.toMatch(/\u001b\[/);
    // A single issue renders one section, no rule.
    const single = run(directory, ["show", first.id, "--md"]);
    expect(single.status).toBe(0);
    expect(single.stdout).toContain(`## ${first.id} — first md`);
    expect(single.stdout).not.toMatch(/^---$/m);
    // Empty list says so.
    const empty = run(directory, ["list", "--closed", "--markdown"]);
    expect(empty.status).toBe(0);
    expect(empty.stdout).toContain("*(empty)*");
    // Generic records: bullets for scalars, table for history.
    const ping = run(directory, ["ping", "--markdown"]);
    expect(ping.stdout).toContain("- **ok:** true");
    const history = run(directory, ["history", first.id, "--markdown"]);
    expect(history.status).toBe(0);
    expect(history.stdout).toContain("| id |");
  });

  it("attaches file paths with metadata, dedupes, and detaches", () => {
    const directory = workspace();
    json(directory, ["init"]);
    writeFileSync(join(directory, "foo.yaml"), "kind: config\n");
    // Bare path resolves to workspace-relative; inline JSON attaches metadata.
    const created = json<{ id: string; attachments: ReadonlyArray<{ path: string; metadata: Record<string, unknown> }> }>(directory, ["create", "with files", "--attach", "foo.yaml", "--attach", "docs/plan.md={\"kind\":\"plan\"}"]);
    expect(created.attachments).toEqual([
      { path: "foo.yaml", metadata: {} },
      { path: "docs/plan.md", metadata: { kind: "plan" } },
    ]);
    // Repeat attach of the same path is a no-op; new paths append.
    const attached = json<{ attachments: ReadonlyArray<{ path: string }> }>(directory, ["attach", created.id, "foo.yaml"]);
    expect(attached.attachments).toHaveLength(2);
    const added = json<{ attachments: ReadonlyArray<{ path: string }> }>(directory, ["attach", created.id, "notes/spec.yaml", "--attach-metadata", "kind=spec"]);
    expect(added.attachments.map((attachment) => attachment.path)).toEqual(["foo.yaml", "docs/plan.md", "notes/spec.yaml"]);
    const shownIssue = json<ReadonlyArray<{ attachments: ReadonlyArray<{ path: string; metadata: Record<string, unknown> }> }>>(directory, ["show", created.id]);
    expect(shownIssue[0]!.attachments[2]).toEqual({ path: "notes/spec.yaml", metadata: { kind: "spec" } });
    // detach removes by path; removing an absent path is a no-op.
    const removed = json<{ attachments: ReadonlyArray<{ path: string }> }>(directory, ["detach", created.id, "docs/plan.md"]);
    expect(removed.attachments.map((attachment) => attachment.path)).toEqual(["foo.yaml", "notes/spec.yaml"]);
    const again = json<{ attachments: ReadonlyArray<{ path: string }> }>(directory, ["update", created.id, "--detach", "missing.md"]);
    expect(again.attachments).toHaveLength(2);
    const shown = run(directory, ["show", created.id]);
    expect(shown.stdout).toContain("ATTACHMENTS:");
  });
  it("shows separate attachments and evidences sections in the human output", () => {
    const directory = workspace();
    json(directory, ["init"]);
    writeFileSync(join(directory, "log.txt"), "hello\n");
    writeFileSync(join(directory, "dot.png"), Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const created = json<{ id: string }>(directory, ["create", "with evidence"]);
    json(directory, ["attach", created.id, "log.txt"]);
    const attached = json<{ attachments: ReadonlyArray<{ kind?: string; id?: string; name?: string }> }>(directory, ["attach", created.id, "--evidence", "dot.png"]);
    const blobId = attached.attachments.find((attachment) => attachment.kind === "evidence")?.id;
    expect(blobId).toMatch(/^ev-[a-z0-9]{6}$/);
    const shown = run(directory, ["show", created.id]);
    expect(shown.stdout).toContain("ATTACHMENTS:");
    expect(shown.stdout).toContain("log.txt");
    expect(shown.stdout).toContain("EVIDENCES (1)");
    expect(shown.stdout).toContain(`dot.png (${blobId}, 0.0 kB)`);
    expect(shown.stdout).toContain("terminal lacks inline-image support");
    // JSON output stays agent-stable: no human sections, no escape bytes.
    const [jsonShown] = json<{ attachments: ReadonlyArray<{ kind?: string; id?: string; name?: string }> }>(directory, ["show", created.id]);
    expect(jsonShown.attachments.find((attachment) => attachment.kind === "evidence")).toMatchObject({ id: blobId, name: "dot.png" });
    expect(run(directory, ["show", created.id, "--json"]).stdout).not.toContain("\x1b");
  });
  it("ingests every path after --evidence and counts them in the confirmation (tasks-iz6n)", () => {
    const directory = workspace();
    json(directory, ["init"]);
    for (const name of ["a.svg", "b.svg", "c.svg"]) writeFileSync(join(directory, name), `<svg id="${name}"/>`);
    const created = json<{ id: string }>(directory, ["create", "multi evidence"]);
    const human = run(directory, ["attach", created.id, "--evidence", "a.svg", "b.svg", "c.svg"]);
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toContain("Attached 3 evidence files to");
    const [shown] = json<ReadonlyArray<{ attachments: ReadonlyArray<{ kind?: string; name?: string; path?: string }> }>>(directory, ["show", created.id]);
    expect(shown!.attachments.filter((attachment) => attachment.kind === "evidence").map((attachment) => attachment.name)).toEqual(["a.svg", "b.svg", "c.svg"]);
    expect(shown!.attachments.some((attachment) => attachment.path !== undefined)).toBe(false);
    // Repeated --evidence flags mix with trailing paths; re-attaching a name replaces in place.
    writeFileSync(join(directory, "d.svg"), "<svg/>");
    const mixed = json<{ attachments: ReadonlyArray<{ kind?: string; name?: string }> }>(directory, ["attach", created.id, "--evidence", "a.svg", "--evidence", "d.svg", "b.svg"]);
    expect(mixed.attachments.map((attachment) => attachment.name)).toEqual(["c.svg", "a.svg", "d.svg", "b.svg"]);
    expect(run(directory, ["attach", created.id, "--evidence", "c.svg"]).stdout).toContain("Attached 1 evidence file to");
  });
  it("fails loudly and stores nothing when an evidence path is missing or names collide (tasks-iz6n)", () => {
    const directory = workspace();
    json(directory, ["init"]);
    mkdirSync(join(directory, "sub"));
    writeFileSync(join(directory, "a.svg"), "<svg/>");
    writeFileSync(join(directory, "sub", "a.svg"), "<svg/>");
    const created = json<{ id: string }>(directory, ["create", "strict evidence"]);
    const missing = run(directory, ["attach", created.id, "--evidence", "a.svg", "nope.svg", "gone.png"]);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain("nope.svg, gone.png");
    const clash = run(directory, ["attach", created.id, "--evidence", "a.svg", "sub/a.svg"]);
    expect(clash.status).not.toBe(0);
    expect(clash.stderr).toContain("sub/a.svg");
    const [shown] = json<ReadonlyArray<{ attachments: readonly unknown[] }>>(directory, ["show", created.id]);
    expect(shown!.attachments).toEqual([]);
  });
  it("ingests piped stdin as evidence with --evidence - --name and replaces by name (tasks-7xbx)", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const created = json<{ id: string }>(directory, ["create", "stdin evidence"]);
    type Blob = { kind?: string; id?: string; name?: string; mime?: string; size?: number };
    const first = json<{ attachments: readonly Blob[] }>(directory, ["attach", created.id, "--evidence", "-", "--name", "mock.svg"], "<svg id=\"v1\"/>");
    const blob = first.attachments.find((attachment) => attachment.kind === "evidence");
    expect(blob).toMatchObject({ name: "mock.svg", mime: "image/svg+xml", size: 14 });
    const human = run(directory, ["attach", created.id, "--evidence", "-", "--name", "mock.svg"], "<svg id=\"version-2\"/>");
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toContain("Attached 1 evidence file to");
    // Stdin mixes with file paths in one call.
    writeFileSync(join(directory, "log.txt"), "hello\n");
    const mixed = json<{ attachments: readonly Blob[] }>(directory, ["attach", created.id, "--evidence", "log.txt", "-", "--name", "notes.md"], "# notes\n");
    expect(mixed.attachments.map(({ id, name, mime, size }) => ({ id, name, mime, size }))).toEqual([
      { id: blob!.id, name: "mock.svg", mime: "image/svg+xml", size: 21 },
      { id: expect.stringMatching(/^ev-/), name: "log.txt", mime: "text/plain", size: 6 },
      { id: expect.stringMatching(/^ev-/), name: "notes.md", mime: "text/markdown", size: 8 },
    ]);
  });
  it("rejects --evidence - without --name, with empty stdin, or a path-like name (tasks-7xbx)", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const created = json<{ id: string }>(directory, ["create", "stdin errors"]);
    const noName = run(directory, ["attach", created.id, "--evidence", "-"], "<svg/>");
    expect(noName.status).not.toBe(0);
    expect(noName.stderr).toContain("--evidence - requires --name");
    const empty = run(directory, ["attach", created.id, "--evidence", "-", "--name", "x.svg"], "");
    expect(empty.status).not.toBe(0);
    expect(empty.stderr).toContain("read nothing from stdin");
    const pathName = run(directory, ["attach", created.id, "--evidence", "-", "--name", "sub/x.svg"], "<svg/>");
    expect(pathName.status).not.toBe(0);
    expect(pathName.stderr).toContain("bare file name");
    const strayName = run(directory, ["attach", created.id, "--evidence", "a.svg", "--name", "x.svg"]);
    expect(strayName.status).not.toBe(0);
    expect(strayName.stderr).toContain("--name applies only to --evidence -");
    const [shown] = json<ReadonlyArray<{ attachments: readonly unknown[] }>>(directory, ["show", created.id]);
    expect(shown!.attachments).toEqual([]);
  });
  it("sets the plan via the attachment system and replaces it on update", () => {
    const directory = workspace();
    json(directory, ["init"]);
    writeFileSync(join(directory, "v1.md"), "plan v1\n");
    writeFileSync(join(directory, "v2.md"), "plan v2\n");
    writeFileSync(join(directory, "side.md"), "side\n");
    // --plan attaches with kind=plan metadata.
    const created = json<{ id: string; attachments: ReadonlyArray<{ path: string; metadata: Record<string, unknown> }> }>(directory, ["create", "planned", "--plan", "v1.md"]);
    expect(created.attachments).toEqual([{ path: "v1.md", metadata: { kind: "plan" } }]);
    // A plain attachment coexists with the plan.
    json(directory, ["attach", created.id, "side.md"]);
    // Setting a new plan replaces the old plan attachment only.
    const updated = json<{ attachments: ReadonlyArray<{ path: string; metadata: Record<string, unknown> }> }>(directory, ["update", created.id, "--plan", "v2.md"]);
    expect(updated.attachments).toEqual([
      { path: "side.md", metadata: {} },
      { path: "v2.md", metadata: { kind: "plan" } },
    ]);
  });

  it("prints and installs the agent skill", () => {
    const directory = workspace();
    // Default: full SKILL.md content; works outside a workspace.
    const printed = run(directory, ["skill"]);
    expect(printed.status).toBe(0);
    expect(printed.stdout).toContain("name: tasks");
    expect(printed.stdout).toContain("## Attachments, plans, evidence");
    // path subcommand: location only.
    const path = run(directory, ["skill", "path"]);
    expect(path.stdout.trim()).toMatch(/SKILL\.md$/);
    // --install copies the skill directory into the target directory —
    // real files, never a symlink.
    const installDir = join(directory, "skills");
    const installed = run(directory, ["skill", "--install", installDir]);
    expect(installed.status).toBe(0);
    const installedFile = join(installDir, "tasks", "SKILL.md");
    expect(lstatSync(installedFile).isSymbolicLink()).toBe(false);
    expect(readFileSync(installedFile, "utf8")).toContain("name: tasks");
  });

  it("installs the skill skills.sh-style: project default, conflict guard, --force, --global", () => {
    const directory = workspace();
    json(directory, ["init"]);
    // Existing .agents/skills makes project-local the silent default.
    mkdirSync(join(directory, ".agents", "skills"), { recursive: true });
    const local = run(directory, ["skill", "install"]);
    expect(local.status).toBe(0);
    expect(local.stdout).toContain(".agents/skills/tasks");
    // Re-installing an untouched copy needs no consent and writes nothing.
    const again = run(directory, ["skill", "install"]);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("already current");
    // A hand-edited copy is a conflict: non-interactive runs refuse without --force.
    appendFileSync(join(directory, ".agents", "skills", "tasks", "SKILL.md"), "\nlocal edit\n");
    const conflict = run(directory, ["skill", "install"]);
    expect(conflict.status).not.toBe(0);
    expect(conflict.stderr).toContain("--force");
    expect(readFileSync(join(directory, ".agents", "skills", "tasks", "SKILL.md"), "utf8")).toContain("name: tasks");
    // --force replaces (still a real copy); --global targets ~/.agents/skills of the given HOME.
    const forced = run(directory, ["skill", "install", "--force"]);
    expect(forced.status).toBe(0);
    expect(lstatSync(join(directory, ".agents", "skills", "tasks", "SKILL.md")).isSymbolicLink()).toBe(false);
    const home = join(directory, "home");
    const global = run(directory, ["skill", "install", "--global"], undefined, { HOME: home });
    expect(global.status).toBe(0);
    expect(readFileSync(join(home, ".agents", "skills", "tasks", "SKILL.md"), "utf8")).toContain("name: tasks");
  });

  it("installs the skill into per-agent roots via --tool", () => {
    const directory = workspace();
    json(directory, ["init"]);
    const home = join(directory, "home");
    // --tool claude targets .claude/skills; neither root exists, so project-local is the default.
    const claude = run(directory, ["skill", "install", "--tool", "claude"], undefined, { HOME: home });
    expect(claude.status).toBe(0);
    expect(claude.stdout).toContain(".claude/skills/tasks");
    expect(readFileSync(join(directory, ".claude", "skills", "tasks", "SKILL.md"), "utf8")).toContain("name: tasks");
    // omp global root includes the agent segment: ~/.omp/agent/skills.
    const ompGlobal = run(directory, ["skill", "install", "--tool", "omp", "--global"], undefined, { HOME: home });
    expect(ompGlobal.status).toBe(0);
    expect(readFileSync(join(home, ".omp", "agent", "skills", "tasks", "SKILL.md"), "utf8")).toContain("name: tasks");
    // Unknown tool is refused with the valid choices.
    const bad = run(directory, ["skill", "install", "--tool", "gemini"], undefined, { HOME: home });
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain("unknown --tool");
  });

  // Regression: `worktree` was implemented (runWorktree) and documented in
  // help, but main() never dispatched it — every call died with "unknown
  // command: worktree". Worktree commands only need git, not a .tasks
  // workspace, so they must work in a workspaceless repo too.
  it("dispatches worktree commands in a workspaceless repo and guards writes", () => {
    const repo = workspace();
    const git = (...args: readonly string[]) => { const result = Bun.spawnSync(["git", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" }); expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0); };
    git("init", "-q");
    git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "init");
    // No .tasks anywhere: info still reports the workspace state.
    const info = json<{ tasks: string; tasks_dir: string | null }>(repo, ["worktree", "info"]);
    expect(info.tasks).toBe("none");
    expect(info.tasks_dir).toBeNull();
    // create registers the worktree in the in-repo default pool
    // `<repoRoot>/.worktrees/<name>`; the pool is excluded once via
    // .git/info/exclude and the tracked .gitignore is never written.
    const created = json<{ name: string; created: boolean; path: string }>(repo, ["worktree", "create", "demo"]);
    expect(created).toMatchObject({ name: "demo", created: true });
    expect(created.path).toBe(join(realpathSync(repo), ".worktrees", "demo"));
    expect(existsSync(created.path)).toBe(true);
    json(repo, ["worktree", "create", "second"]);
    expect(existsSync(join(repo, ".gitignore"))).toBe(false);
    const exclude = readFileSync(join(repo, ".git", "info", "exclude"), "utf8");
    expect(exclude.split("\n").filter((line) => line === "/.worktrees/")).toHaveLength(1);
    const status = Bun.spawnSync(["git", "status", "--porcelain"], { cwd: repo, stdout: "pipe" });
    expect(new TextDecoder().decode(status.stdout)).not.toContain(".worktrees");
    const listed = json<ReadonlyArray<{ name: string }>>(repo, ["worktree", "list"]);
    expect(listed.map((entry) => entry.name)).toContain("demo");
    // --readonly blocks worktree mutation like every other write.
    const blocked = run(repo, ["--readonly", "worktree", "create", "other"]);
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toContain("readonly");
    const removed = json<{ removed: boolean }>(repo, ["worktree", "remove", "--force", "demo"]);
    expect(removed.removed).toBe(true);
  });

  it("resolves worktree create against the main root even from inside a linked worktree", () => {
    const repo = workspace();
    const git = (...args: readonly string[]) => { const result = Bun.spawnSync(["git", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" }); expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0); };
    git("init", "-q");
    git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "init");
    const first = json<{ path: string }>(repo, ["worktree", "create", "a"]);
    const nested = json<{ path: string }>(first.path, ["worktree", "create", "b"]);
    expect(nested.path).toBe(join(realpathSync(repo), ".worktrees", "b"));
    expect(existsSync(join(first.path, ".worktrees", "b"))).toBe(false);
  });

  it("runs post_start on a new branch and post_checkout on an existing branch for tk worktree create", () => {
    const repo = workspace();
    const git = (...args: readonly string[]) => { const result = Bun.spawnSync(["git", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" }); expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0); return new TextDecoder().decode(result.stdout).trim(); };
    git("init", "-q");
    git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "init");
    mkdirSync(join(repo, ".tasks"), { recursive: true });
    writeFileSync(join(repo, ".tasks", "config.json"), JSON.stringify({ worktree: { post_start: `touch "${repo}/.ps"`, post_checkout: `touch "${repo}/.pc"`, install: false } }));
    const result = run(repo, ["worktree", "create", "h", "--json"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).not.toContain("ENOENT");
    expect(JSON.parse(result.stdout).hooks).toBeUndefined();
    expect(existsSync(join(repo, ".ps"))).toBe(true);
    expect(existsSync(join(repo, ".pc"))).toBe(false);
    rmSync(join(repo, ".ps"));
    // An existing branch is checked out (no `-b` "already exists" failure) and fires post_checkout only.
    git("branch", "existing");
    const other = run(repo, ["worktree", "create", "other", "--branch", "existing", "--json"]);
    expect(other.status, other.stderr).toBe(0);
    const created = JSON.parse(other.stdout) as { path: string; branch: string };
    expect(created.branch).toBe("existing");
    const head = Bun.spawnSync(["git", "rev-parse", "--abbrev-ref", "HEAD"], { cwd: created.path, stdout: "pipe" });
    expect(new TextDecoder().decode(head.stdout).trim()).toBe("existing");
    expect(existsSync(join(repo, ".pc"))).toBe(true);
    expect(existsSync(join(repo, ".ps"))).toBe(false);
  });

  it("places worktrees through worktree.dir config and surfaces git stderr on duplicates", () => {
    const repo = workspace();
    const git = (...args: readonly string[]) => { const result = Bun.spawnSync(["git", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" }); expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0); };
    git("init", "-q");
    git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "init");
    const grove = mkdtempSync(join(tmpdir(), "tk-grove-"));
    workspaces.push(grove);
    mkdirSync(join(repo, ".tasks"), { recursive: true });
    writeFileSync(join(repo, ".tasks", "config.json"), JSON.stringify({ worktree: { dir: join(grove, "{name}") } }));
    const created = json<{ path: string }>(repo, ["worktree", "create", "first"]);
    expect(created.path).toBe(join(grove, "first"));
    expect(existsSync(created.path)).toBe(true);
    // Creating the same name again is git's error to give; tk forwards its stderr.
    const duplicate = run(repo, ["worktree", "create", "first"]);
    expect(duplicate.status).not.toBe(0);
    expect(duplicate.stderr).toContain("first");
  });
});

describe("tk review record rendering", () => {
  // Canonical Phase-0 scenario per .agents/plans/2026-10-08-task-to-review.md.
  const reviewIssue = () => ({
    _type: "issue",
    id: "tk-142",
    title: "Fix flaky retry logic in uploader",
    description: "Retries in uploader race the refresh mutex; two concurrent refreshes deadlock under load. Serialize refreshes and drop the retry storm.",
    status: "ready-to-review",
    priority: 2,
    branch: "tk/tk-142",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    metadata: {
      worktree: "../platform-api-tk-142",
      changeset: {
        base: "9f13ee4d4b22c3fe41c71935e39f3d439170f2db",
      },
    },
    comments: [
      { id: "c1", issue_id: "tk-142", author: "kyle", text: "will the mutex deadlock under concurrent upload?", created_at: "2026-01-01T00:00:00Z" },
      { id: "c2", issue_id: "tk-142", author: "agent", text: "@kyle serialized refresh via refreshMutex.run — no shared state", created_at: "2026-01-01T00:01:00Z" },
      { id: "c3", issue_id: "tk-142", author: "sarah", text: "prefer channel-based retry", created_at: "2026-01-01T00:02:00Z" },
      { id: "c4", issue_id: "tk-142", author: "agent", text: "@sarah channel would drop ordering guarantees; mutex keeps backpressure", created_at: "2026-01-01T00:03:00Z" },
      { id: "c5", issue_id: "tk-142", author: "alex", text: "bench shows −70% p99; LGTM", created_at: "2026-01-01T00:04:00Z" },
    ],
  });

  it("renders the review record from the fixture via tk show", () => {
    const directory = workspace();
    json(directory, ["init", "--prefix", "tk"]);
    json(directory, ["import"], JSON.stringify(reviewIssue()));
    const shown = run(directory, ["show", "tk-142"]);
    expect(shown.status, shown.stderr).toBe(0);
    // Branch, pinned base, and worktree render from the changeset work record;
    // comments render below. The changeset sections themselves derive live
    // from git and decay to null when the branch is absent (fixture has none).
    for (const fragment of ["Fix flaky retry logic in uploader", "tk/tk-142", "../platform-api-tk-142", "9f13ee4d4b22c3fe41c71935e39f3d439170f2db", "will the mutex deadlock under concurrent upload?", "serialized refresh via refreshMutex.run", "channel-based retry", "ordering guarantees", "bench shows −70% p99; LGTM"]) {
      expect(shown.stdout, fragment).toContain(fragment);
    }
  });

  it("keeps the review metadata in the JSON wire record", () => {
    const directory = workspace();
    json(directory, ["init", "--prefix", "tk"]);
    json(directory, ["import"], JSON.stringify(reviewIssue()));
    const record = json<readonly { metadata: { changeset?: { base?: string } } }[]>(directory, ["show", "tk-142"])[0]!;
    expect(record.metadata.changeset?.base).toBe("9f13ee4d4b22c3fe41c71935e39f3d439170f2db");
  });
});
