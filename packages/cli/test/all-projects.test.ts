import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
const tmp = (): string => { const value = realpathSync(mkdtempSync(join(tmpdir(), "tk-cli-allproj-"))); dirs.push(value); return value; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
// An isolated registry and daemon socket: these tests spawn a daemon and must not leave one in the shared runtime dir
// (daemon.test.ts expects none), nor see other files' workspaces.
const STATE = realpathSync(mkdtempSync(join(tmpdir(), "tk-st-")));
const RUNTIME = realpathSync(mkdtempSync(join(tmpdir(), "tkr-")));
const ISOLATED = { TK_STATE_DIR: STATE, TK_RUNTIME_DIR: RUNTIME } as const;
const HERMETIC = { TK_SESSION: "", TK_HARNESS: "", PI_SESSION_ID: "", CODEX_THREAD_ID: "", CURSOR_AGENT: "", CURSOR_CONVERSATION_ID: "", NO_COLOR: "1" } as const;
const run = (directory: string, args: readonly string[]) => {
  const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...HERMETIC, ...ISOLATED } });
  return { stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr), status: result.exitCode };
};
afterAll(() => { run(tmpdir(), ["daemon", "stop"]); rmSync(STATE, { recursive: true, force: true }); rmSync(RUNTIME, { recursive: true, force: true }); });
const json = <T>(directory: string, args: readonly string[]): T => { const r = run(directory, [...args, "--json"]); expect(r.status, r.stderr).toBe(0); return JSON.parse(r.stdout) as T; };
const keyOf = (directory: string): string => json<{ workspaces: readonly { key: string; path: string }[] }>(directory, ["workspaces"]).workspaces.find((w) => realpathSync(w.path) === directory)!.key;
const git = (directory: string, ...args: readonly string[]): void => {
  const r = Bun.spawnSync(["git", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(r.stderr)}`);
};

interface Row { id: string; title: string; status: string; qualifiedId: string; project: { key: string; path: string } }
/** Other test files share the registry (and the repo's own workspace may be in it), so assertions look only at the keys under test. */
const ours = (listing: Listing, ...keys: readonly string[]): readonly string[] => listing.items.filter((row) => keys.includes(row.project.key)).map((row) => row.qualifiedId);
interface Listing { items: readonly Row[]; skipped: readonly { key: string; error: { message: string } }[] }

/** Two initialised projects, one task each (plus a second, high-priority one in alpha). */
function twoProjects() {
  const a = tmp(); const b = tmp();
  json(a, ["init", "--prefix", "aa"]); json(b, ["init", "--prefix", "bb"]);
  const ta = json<{ id: string }>(a, ["create", "alpha widget"]);
  const ta2 = json<{ id: string }>(a, ["create", "alpha gadget", "-p", "0"]);
  const tb = json<{ id: string }>(b, ["create", "beta widget"]);
  return { a, b, ta: ta.id, ta2: ta2.id, tb: tb.id, ka: keyOf(a), kb: keyOf(b) };
}

describe("tk list|ready|search --all-projects", () => {
  it("lists across projects with qualified ids and a project-tagged JSON shape", () => {
    const { a, b, ta, tb, ka, kb } = twoProjects();
    const listing = json<Listing>(a, ["list", "-A"]);
    const qualified = listing.items.map((row) => row.qualifiedId);
    expect(qualified).toContain(`${ka}:${ta}`);
    expect(qualified).toContain(`${kb}:${tb}`);
    const row = listing.items.find((r) => r.id === tb)!;
    expect(row.project.key).toBe(kb);
    expect(realpathSync(row.project.path)).toBe(b);
    expect(row.title).toBe("beta widget");
    // Same from a directory that is not a project at all.
    expect(ours(json<Listing>(tmp(), ["list", "--all-projects"]), ka, kb).sort()).toEqual(ours(listing, ka, kb).sort());
    const human = run(a, ["list", "-A"]);
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toContain(`${ka}:${ta}`);
    expect(human.stdout).toContain(`${kb}:${tb}`);
    expect(human.stdout).toMatch(/across \d+ projects/);
    const md = run(a, ["list", "-A", "--markdown"]);
    expect(md.status).toBe(0);
    expect(md.stdout).toContain(`${kb}:${tb}`);
  });

  it("honours filters, ready, and search", () => {
    const { a, ka, ta, ta2, kb, tb } = twoProjects();
    const p0 = json<Listing>(a, ["list", "-A", "--priority", "0"]);
    expect(ours(p0, ka, kb)).toEqual([`${ka}:${ta2}`]);
    expect(ours(json<Listing>(a, ["list", "-A", "--closed"]), ka, kb)).toEqual([]);
    const ready = json<Listing>(a, ["ready", "-A"]);
    expect([...ours(ready, ka, kb)].sort()).toEqual([`${ka}:${ta}`, `${ka}:${ta2}`, `${kb}:${tb}`].sort());
    expect(ours(json<Listing>(a, ["ready", "-A", "--priority", "0"]), ka, kb)).toEqual([`${ka}:${ta2}`]);
    const found = json<Listing>(a, ["search", "-A", "widget"]);
    expect([...ours(found, ka, kb)].sort()).toEqual([`${ka}:${ta}`, `${kb}:${tb}`].sort());
    expect(run(a, ["search", "-A", "widget"]).stdout).toContain("matching 'widget'");
  });

  it("reports a project the daemon cannot read as one dim stderr line and in JSON", () => {
    const { a, ka, ta } = twoProjects();
    const gone = tmp();
    json(gone, ["init", "--prefix", "gg"]);
    const goneKey = keyOf(gone);
    rmSync(join(gone, ".tasks"), { recursive: true, force: true });
    const r = run(a, ["list", "-A", "--json"]);
    expect(r.status, r.stderr).toBe(0);
    const listing = JSON.parse(r.stdout) as Listing;
    expect(listing.skipped.map((s) => s.key)).toContain(goneKey); // earlier tests' deleted temp projects stay registered, so others may be listed too
    expect(listing.items.map((row) => row.qualifiedId)).toContain(`${ka}:${ta}`);
    const warnings = r.stderr.split("\n").filter((line) => line.includes("skipped"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(goneKey);
    expect(warnings[0]).toContain(`${listing.skipped.length} project`);
  });

  it("leaves the plain commands alone", () => {
    const { a, ta } = twoProjects();
    const plain = json<readonly { id: string }[]>(a, ["list"]);
    expect(Array.isArray(plain)).toBe(true);
    expect(plain.map((row) => row.id)).toContain(ta);
    expect(run(a, ["list"]).stdout).not.toContain("across");
  });
});

describe("tk review across projects", () => {
  interface Review { ids: readonly string[]; source: string; web: string | null; tui: string | null }

  it("mixed qualified ids give one /p/<key>/… link, in the given order", () => {
    const { a, ta, ta2, tb, ka, kb } = twoProjects();
    const review = json<Review>(a, ["review", `${kb}:${tb}`, ta, `${ka}:${ta2}`]);
    expect(review.ids).toEqual([`${kb}:${tb}`, `${ka}:${ta}`, `${ka}:${ta2}`]);
    expect(review.web).toBe(`http://localhost:21579/p/${kb}/tasks/${tb}?review=${kb}:${tb},${ka}:${ta},${ka}:${ta2}`);
    expect(review.tui).toBeNull();
    const human = run(a, ["review", `${kb}:${tb}`, ta]);
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toContain(`/p/${kb}/tasks/${tb}?review=`);
  });

  it("an unknown task in another project fails naming it", () => {
    const { a, ta, kb } = twoProjects();
    const r = run(a, ["review", ta, `${kb}:bb-nope`]);
    expect(r.status).not.toBe(0);
    expect(r.stderr + r.stdout).toContain(`${kb}:bb-nope`);
  });

  it("ids all in the current project print exactly what they print today", () => {
    const { a, ta, ta2, ka } = twoProjects();
    const plain = json<Review>(a, ["review", ta, ta2]);
    expect(plain.web).toBe(`http://localhost:21579/tasks/${ta}?review=${ta},${ta2}&ws=${a}`);
    expect(plain.tui).toBe(`tk://task?review=${ta},${ta2}`);
    // Qualifying them with the current project's own key changes nothing.
    expect(json<Review>(a, ["review", `${ka}:${ta}`, ta2])).toEqual(plain);
    // All ids in one other project: same plain output, run against that project.
    const elsewhere = json<Review>(tmp(), ["review", `${ka}:${ta}`, `${ka}:${ta2}`]);
    expect(elsewhere).toEqual(plain);
  });
});

describe("tk finish handoff across projects", () => {
  /** A project in a git repo with one commit, a task worked on and committed to. */
  const worked = (prefix: string) => {
    const repo = tmp();
    git(repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, "base.txt"), "base\n");
    git(repo, "add", ".");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-m", "init");
    json(repo, ["init", "--prefix", prefix]);
    const task = json<{ id: string }>(repo, ["create", `${prefix} work`]);
    const w = json<{ path: string }>(repo, ["work", task.id]);
    mkdirSync(w.path, { recursive: true });
    writeFileSync(join(w.path, "f.txt"), "x\n");
    git(w.path, "add", "f.txt");
    git(w.path, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-m", "work");
    return { repo, id: task.id, key: keyOf(repo) };
  };

  it("is plain while the session's tasks are in one project, qualified once they span two", () => {
    const one = worked("oo"); const two = worked("tt");
    // Make sure the daemon (which reads the other projects) is up.
    expect(run(one.repo, ["list", "-A", "--json"]).status).toBe(0);
    const first = json<{ handoff: { ids: readonly string[]; command: string; web: string; markdown: string } }>(one.repo, ["finish", one.id, "--session", "s-multi"]);
    expect(first.handoff.ids).toEqual([one.id]);
    expect(first.handoff.web).toBe(`http://localhost:21579/tasks/${one.id}?ws=${one.repo}`);
    const second = json<{ handoff: { ids: readonly string[]; command: string; web: string; markdown: string } }>(two.repo, ["finish", two.id, "--session", "s-multi"]);
    expect(second.handoff.ids).toEqual([`${one.key}:${one.id}`, `${two.key}:${two.id}`]);
    expect(second.handoff.command).toBe(`tk review ${one.key}:${one.id} ${two.key}:${two.id}`);
    expect(second.handoff.web).toBe(`http://localhost:21579/p/${one.key}/tasks/${one.id}?review=${one.key}:${one.id},${two.key}:${two.id}`);
    expect(second.handoff.markdown).toContain(`[tk review ${one.key}:${one.id} ${two.key}:${two.id}]`);
  });
});
