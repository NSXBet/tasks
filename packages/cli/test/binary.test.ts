/**
 * The compiled `tk` binary carries its data files (tasks-laor). SKILL.md and
 * tk-section.md used to be read from disk next to the source, which a
 * `bun build --compile` binary does not have, so every released binary failed
 * `tk skill …` and `tk onboard …` and reported the doctor "Installs" row as
 * unavailable. This builds the binary the way the release workflow does
 * (.github/workflows/build-binaries.yml, host target) and drives it from a
 * directory with no source tree around it.
 *
 * Everything lands in temp dirs: the binary, the project, HOME and the cache
 * dir the binary extracts its skill into.
 */
import { tmpdir } from "node:os";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { VERSION } from "../src/presentation.js";
import { readSkillStamp, skillHash, stampSkill, unstampSkill } from "../src/skill.js";

const repo = join(import.meta.dir, "../../..");
const source = join(repo, "packages/cli/src/tk.ts");
const shippedSkill = readFileSync(join(repo, "packages/cli/skills/tasks/SKILL.md"), "utf8");

let base = "";
let binary = "";
let project = "";
let home = "";
let cache = "";

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
function spawn(command: readonly string[], cwd: string): { readonly stdout: string; readonly stderr: string; readonly status: number } {
  const result = Bun.spawnSync([...command], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, HOME: home, XDG_CACHE_HOME: cache, NO_COLOR: "1" } });
  return { stdout: decode(result.stdout), stderr: decode(result.stderr), status: result.exitCode };
}
const tk = (...args: string[]) => spawn([binary, ...args], project);
const dev = (...args: string[]) => spawn([process.execPath, source, ...args], project);

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "tk-binary-")));
  binary = join(base, "tk");
  project = join(base, "project");
  home = join(base, "home");
  cache = join(base, "cache");
  for (const dir of [project, home, cache]) mkdirSync(dir);
  // The release command, minus --target: the host target needs no download.
  const build = spawn([process.execPath, "build", "--compile", "--minify", "--sourcemap=none", "--define", "TK_BUILD_REF='binary-test'", source, "--outfile", binary], repo);
  if (build.status !== 0 || !existsSync(binary)) throw new Error(`bun build --compile failed (${build.status}): ${build.stderr}${build.stdout}`);
  const init = tk("init");
  if (init.status !== 0) throw new Error(`tk init failed in the compiled binary: ${init.stderr}`);
}, 120_000);

afterAll(() => { if (base !== "") rmSync(base, { recursive: true, force: true }); });

describe("compiled binary: embedded skill and onboard template", () => {
  it("tk skill prints the shipped skill; tk skill path names a real file holding it", () => {
    const printed = tk("skill");
    expect(printed.status, printed.stderr).toBe(0);
    // console.log appends the newline, as in the dev path.
    expect(printed.stdout).toBe(`${shippedSkill}\n`);
    expect(printed.stdout).toBe(dev("skill").stdout);
    const path = tk("skill", "path");
    expect(path.status, path.stderr).toBe(0);
    const file = path.stdout.trim();
    // Extracted under the (temp) cache dir — a path another process can read, not the binary's virtual filesystem.
    expect(file).toBe(join(cache, "tasks", "skill", "tasks", "SKILL.md"));
    expect(readFileSync(file, "utf8")).toBe(shippedSkill);
    // Stable: a second run names the same file and leaves it alone.
    expect(tk("skill", "path").stdout.trim()).toBe(file);
  });

  it("tk skill install stamps the same version and content hash as the dev path", () => {
    const fromBinary = join(base, "skills-binary");
    const fromDev = join(base, "skills-dev");
    const installed = tk("skill", "install", "--install", fromBinary);
    expect(installed.status, installed.stderr).toBe(0);
    expect(dev("skill", "install", "--install", fromDev).status).toBe(0);
    const content = readFileSync(join(fromBinary, "tasks", "SKILL.md"), "utf8");
    expect(content).toBe(readFileSync(join(fromDev, "tasks", "SKILL.md"), "utf8"));
    expect(content).toBe(stampSkill(shippedSkill, VERSION));
    expect(readSkillStamp(content)).toEqual({ version: VERSION, hash: skillHash(shippedSkill) });
    expect(unstampSkill(content)).toBe(shippedSkill);
    const again = tk("skill", "install", "--install", fromBinary);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toContain("already current");
  });

  it("tk onboard prints, installs and checks the managed block; the block is the one the dev path writes", () => {
    const printed = tk("onboard");
    expect(printed.status, printed.stderr).toBe(0);
    expect(printed.stdout).toBe(dev("onboard").stdout);
    expect(printed.stdout).toContain("tk finish <id> --session <sid>");
    const missing = tk("onboard", "check");
    expect(missing.status).toBe(1);
    expect(missing.stderr + missing.stdout).toContain("AGENTS.md not found");
    const install = tk("onboard", "install");
    expect(install.status, install.stderr).toBe(0);
    const check = tk("onboard", "check");
    expect(check.status, check.stderr + check.stdout).toBe(0);
    // The dev tk reads the binary's block as current: same body, same hash.
    expect(dev("onboard", "check").status).toBe(0);
    const fromBinary = readFileSync(join(project, "AGENTS.md"), "utf8");
    rmSync(join(project, "AGENTS.md"));
    expect(dev("onboard", "install").status).toBe(0);
    expect(readFileSync(join(project, "AGENTS.md"), "utf8")).toBe(fromBinary);
  });

  it("tk skill status, the doctor Installs row and the prime stale warning work without a source tree", () => {
    mkdirSync(join(project, ".agents", "skills"), { recursive: true });
    expect(tk("skill", "install", "--local").status).toBe(0);
    const status = tk("skill", "status", "--json");
    expect(status.status, status.stderr).toBe(0);
    const report = JSON.parse(status.stdout) as { ok: boolean; counts: Record<string, number>; installs: ReadonlyArray<{ kind: string; tool: string | null; scope: string; state: string; version: string | null }> };
    expect(report.ok).toBe(true);
    expect(report.installs.find((row) => row.kind === "skill" && row.tool === "agents" && row.scope === "project")).toMatchObject({ state: "current", version: VERSION });
    expect(report.installs.find((row) => row.kind === "block" && row.state === "current")).toMatchObject({ version: VERSION });
    const doctor = tk("doctor");
    expect(doctor.status, doctor.stderr).toBe(0);
    expect(doctor.stdout).toMatch(new RegExp(`Installs: +✓ 2 current \\(tk ${VERSION.replaceAll(".", "\\.")}\\)`));
    expect(tk("prime").stdout).not.toContain("⚠");
    // An older tk's untouched install is stale: prime names it and its fix.
    const older = stampSkill(shippedSkill.replace("# Tasks\n", "# Tasks\n\nGuidance an older tk shipped.\n"), "0.6.0");
    writeFileSync(join(project, ".agents", "skills", "tasks", "SKILL.md"), older);
    expect(tk("doctor").stdout).toMatch(/Installs: +⚠ 1 current, 1 stale — run: tk skill status/);
    const prime = tk("prime");
    expect(prime.status, prime.stderr).toBe(0);
    expect(prime.stdout).toContain(`⚠ agents project skill is stale (0.6.0 → ${VERSION}) — run: tk skill install --local`);
  });
});
