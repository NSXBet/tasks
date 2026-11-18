import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseReviewParam, REVIEW_PARAM, WORKSPACE_PARAM } from "@tasks/domain";
import { registerRuntime, WEB_RUNTIME_ID } from "@tasks/surface";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
function scratch(): string { const value = realpathSync(mkdtempSync(join(tmpdir(), "tk-review-"))); dirs.push(value); return value; }
afterEach(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); dirs.length = 0; });

function run(directory: string, args: readonly string[], env: Record<string, string> = {}): { readonly stdout: string; readonly stderr: string; readonly status: number } {
  const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1", ...env } });
  return { stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr), status: result.exitCode };
}
function json<T>(directory: string, args: readonly string[]): T {
  const result = run(directory, [...args, "--json"]);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as T;
}

interface Review { readonly ids: readonly string[]; readonly source: string; readonly web: string | null; readonly tui: string | null }

/** Workspace with three tasks a, b, c (all open). */
function seeded(): { repo: string; a: string; b: string; c: string } {
  const repo = scratch();
  json(repo, ["init", "--prefix", "tk"]);
  const [a, b, c] = ["one", "two", "three"].map((title) => json<{ id: string }>(repo, ["create", title]).id) as [string, string, string];
  return { repo, a, b, c };
}

/** A directory whose `open` / `xdg-open` record their argument instead of launching a browser. */
function opener(repo: string): { readonly path: string; readonly opened: () => string | null } {
  const bin = join(repo, "fake-bin");
  const log = join(repo, "opened.txt");
  mkdirSync(bin);
  for (const name of ["open", "xdg-open"]) { writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s' "$1" > '${log}'\n`); chmodSync(join(bin, name), 0o755); }
  return {
    path: `${bin}:${process.env["PATH"] ?? ""}`,
    opened: () => { for (let attempt = 0; attempt < 100 && !existsSync(log); attempt += 1) Bun.sleepSync(20); return existsSync(log) ? readFileSync(log, "utf8") : null; },
  };
}

describe("tk review [id…] (R78, R89–R91)", () => {
  it("several ids: the ordered list is the review — task view of the first, filter = the list, on both doors", () => {
    const { repo, a, b, c } = seeded();
    const review = json<Review>(repo, ["review", c, a, b]);
    expect(review.ids).toEqual([c, a, b]);
    expect(review.source).toBe("ids");
    expect(review.tui).toBe(`tk://task?review=${c},${a},${b}`);
    expect(review.web).toBe(`http://localhost:21579/tasks/${c}?review=${c},${a},${b}&ws=${repo}`);
    const url = new URL(review.web!);
    expect(parseReviewParam(url.searchParams.get(REVIEW_PARAM))).toEqual([c, a, b]);
    expect(url.searchParams.get(WORKSPACE_PARAM)).toBe(repo);
  });

  it("duplicate ids are dropped, keeping the first occurrence", () => {
    const { repo, a, b } = seeded();
    expect(json<Review>(repo, ["review", b, a, b, a]).ids).toEqual([b, a]);
    // Repeating one id is still a single-task review.
    expect(json<Review>(repo, ["review", a, a]).tui).toBe(`tk://diff/${a}`);
  });

  it("one id is the single-task review: the diff deep link and the task's own web door", () => {
    const { repo, a } = seeded();
    const review = json<Review>(repo, ["review", a]);
    expect(review).toEqual({ ids: [a], source: "ids", web: `http://localhost:21579/tasks/${a}?ws=${repo}`, tui: `tk://diff/${a}` });
    expect(review.web).toBe(json<readonly { review_doors: { web: string } }[]>(repo, ["show", a])[0]!.review_doors.web);
  });

  it("no ids: every task in ready-to-review", () => {
    const { repo, a, b, c } = seeded();
    expect(json<Review>(repo, ["review"])).toEqual({ ids: [], source: "ready-to-review", web: null, tui: null });
    const empty = run(repo, ["review"]);
    expect(empty.status).toBe(0);
    expect(empty.stdout).toContain("No tasks in ready-to-review");
    json(repo, ["update", b, "--status", "ready-to-review"]);
    json(repo, ["update", c, "--status", "ready-to-review"]);
    const review = json<Review>(repo, ["review"]);
    expect(review.source).toBe("ready-to-review");
    expect([...review.ids].sort()).toEqual([b, c].sort());
    expect(review.ids).not.toContain(a);
    expect(review.tui).toBe(`tk://task?review=${review.ids.join(",")}`);
  });

  it("unknown ids fail, naming every one of them", () => {
    const { repo, a, b } = seeded();
    const many = run(repo, ["review", a, "tk-nope", b, "tk-zzz"]);
    expect(many.status).not.toBe(0);
    expect(many.stderr).toContain("unknown task ids: tk-nope, tk-zzz");
    const one = run(repo, ["review", "tk-nope", "--json"]);
    expect(one.status).not.toBe(0);
    expect(JSON.parse(one.stderr).error.message).toBe("unknown task id: tk-nope");
    const web = run(repo, ["review", a, "tk-nope", "--web"], { PATH: opener(repo).path });
    expect(web.status).not.toBe(0);
    expect(existsSync(join(repo, "opened.txt"))).toBe(false);
  });

  it("--web hands the review URL to the browser instead of opening the TUI", async () => {
    const { repo, a, b } = seeded();
    await registerRuntime(join(repo, ".tasks"), { id: WEB_RUNTIME_ID, kind: "web", pid: process.pid, port: 5999, url: "http://127.0.0.1:5999", workspace: repo, startedAt: new Date().toISOString() });
    const browser = opener(repo);
    const result = run(repo, ["review", b, a, "--web"], { PATH: browser.path });
    expect(result.status, result.stderr).toBe(0);
    const url = `http://127.0.0.1:5999/tasks/${b}?review=${b},${a}&ws=${repo}`;
    expect(result.stdout).toContain(url);
    expect(browser.opened()).toBe(url);
  });

  it("--json opens nothing, with or without --web", () => {
    const { repo, a, b } = seeded();
    const browser = opener(repo);
    const result = run(repo, ["review", a, b, "--web", "--json"], { PATH: browser.path });
    expect(result.status, result.stderr).toBe(0);
    expect((JSON.parse(result.stdout) as Review).ids).toEqual([a, b]);
    Bun.sleepSync(200);
    expect(existsSync(join(repo, "opened.txt"))).toBe(false);
  });

  it("help names the list form, --web and the no-ids default", () => {
    const { repo } = seeded();
    const help = run(repo, ["review", "-h"]).stdout;
    expect(help).toContain("review [id…] [--web]");
    expect(help).toContain("No ids = every task in ready-to-review");
  });
});
