import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
function workspace(): string { const value = mkdtempSync(join(tmpdir(), "tk-kind-")); dirs.push(value); return value; }
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function run(directory: string, args: readonly string[], input?: string): { readonly stdout: string; readonly stderr: string; readonly status: number } {
  const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args], { stdin: input === undefined ? undefined : new TextEncoder().encode(input), stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } });
  return { stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr), status: result.exitCode };
}
function json<T>(directory: string, args: readonly string[], input?: string): T {
  const result = run(directory, [...args, "--json"], input);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as T;
}

interface Row { readonly kind?: string; readonly id?: string; readonly name?: string; readonly path?: string; readonly metadata?: Record<string, unknown> }
/** `{ <evidence name>: <evidence kind | null> }` off `tk show --json`. */
const kinds = (directory: string, id: string): Record<string, unknown> =>
  Object.fromEntries(json<readonly { attachments: readonly Row[] }[]>(directory, ["show", id])[0]!.attachments.filter((row) => row.kind === "evidence").map((row) => [row.name, row.metadata?.["evidence_kind"] ?? null]));

function seeded(): { directory: string; id: string; file: (name: string, body?: string) => string } {
  const directory = workspace();
  json(directory, ["init", "--prefix", "tk"]);
  const id = json<{ id: string }>(directory, ["create", "evidence kinds"]).id;
  return { directory, id, file: (name, body = name) => { const path = join(directory, name); writeFileSync(path, body); return path; } };
}

describe("tk attach --evidence --kind mock|before|after (tasks-ndud)", () => {
  it("tags every evidence blob of the call, files and stdin alike; untagged evidence stays untagged", () => {
    const { directory, id, file } = seeded();
    json(directory, ["attach", id, "--evidence", file("before.txt"), "--kind", "before"]);
    json(directory, ["attach", id, "--evidence", file("after.txt"), "--evidence", file("log.txt"), "--kind", "after"]);
    json(directory, ["attach", id, "--evidence", "-", "--name", "mock.svg", "--kind=mock"], "<svg/>");
    json(directory, ["attach", id, "--evidence", file("plain.txt")]);
    expect(kinds(directory, id)).toEqual({ "before.txt": "before", "after.txt": "after", "log.txt": "after", "mock.svg": "mock", "plain.txt": null });
  });

  it("tk show prints the kind after each tagged evidence and nothing after an untagged one", () => {
    const { directory, id, file } = seeded();
    json(directory, ["attach", id, "--evidence", file("after.txt"), "--kind", "after"]);
    json(directory, ["attach", id, "--evidence", file("plain.txt")]);
    const shown = run(directory, ["show", id]);
    expect(shown.status, shown.stderr).toBe(0);
    expect(shown.stdout).toMatch(/after\.txt \(ev-[a-z0-9]{6}, [\d.]+ kB\) · after\n/);
    expect(shown.stdout).toMatch(/plain\.txt \(ev-[a-z0-9]{6}, [\d.]+ kB\)\n/);
  });

  it("re-attaching a name with another kind updates it in place; without --kind the kind is kept", () => {
    const { directory, id, file } = seeded();
    const first = json<{ attachments: readonly Row[] }>(directory, ["attach", id, "--evidence", file("shot.txt", "v1"), "--kind", "before"]);
    const second = json<{ attachments: readonly Row[] }>(directory, ["attach", id, "--evidence", file("shot.txt", "v2"), "--kind", "after"]);
    expect(second.attachments).toHaveLength(1);
    expect(second.attachments[0]!.id).toBe(first.attachments[0]!.id);
    expect(kinds(directory, id)).toEqual({ "shot.txt": "after" });
    json(directory, ["attach", id, "--evidence", file("shot.txt", "v3")]);
    expect(kinds(directory, id)).toEqual({ "shot.txt": "after" });
  });

  it("rejects an unknown kind, listing the valid ones, and attaches nothing", () => {
    const { directory, id, file } = seeded();
    const bad = run(directory, ["attach", id, "--evidence", file("shot.txt"), "--kind", "sketch"]);
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain('unknown evidence kind "sketch"; valid kinds: mock, before, after');
    const piped = run(directory, ["attach", id, "--evidence", "-", "--name", "mock.svg", "--kind", "Before", "--json"], "<svg/>");
    expect(piped.status).not.toBe(0);
    expect(JSON.parse(piped.stderr).error.message).toContain('unknown evidence kind "Before"; valid kinds: mock, before, after');
    expect(kinds(directory, id)).toEqual({});
  });

  it("--kind is an evidence flag: a path attachment with --kind fails and attaches nothing", () => {
    const { directory, id, file } = seeded();
    const bad = run(directory, ["attach", id, file("notes.md"), "--kind", "before"]);
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain("--kind applies only to --evidence");
    expect(json<readonly { attachments?: readonly Row[] }[]>(directory, ["show", id])[0]!.attachments ?? []).toEqual([]);
    const bare = run(directory, ["attach", id, "--evidence", file("shot.txt"), "--kind"]);
    expect(bare.status).not.toBe(0);
    expect(bare.stderr).toContain("--kind requires value");
  });

  it("help documents --kind", () => {
    const { directory } = seeded();
    expect(run(directory, ["attach", "-h"]).stdout).toContain("--kind mock|before|after");
    expect(run(directory, ["help"]).stdout).toContain("--kind mock|before|after tags them");
  });
});
