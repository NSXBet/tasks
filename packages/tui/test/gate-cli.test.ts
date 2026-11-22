import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";

const main = join(import.meta.dir, "../src/main.tsx");
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const run = (args: readonly string[]) => {
  const result = Bun.spawnSync([process.execPath, main, "annotate", ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  return { status: result.exitCode, stderr: new TextDecoder().decode(result.stderr) };
};

// The gate's own failures exit 2 before any terminal is touched (never 1: that is a reviewer's outcome).
describe("tk-tui annotate: gate flag validation", () => {
  test("strict flags need --gate --json", () => {
    const result = run(["t-1", "--require-approval"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("require --gate --json");
    expect(run(["t-1", "--gate", "--result-file", "/tmp/x.json"]).status).toBe(2);
  });

  test("a result file that exists, or whose folder is missing, is refused", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "tk-gate-cli-")));
    dirs.push(dir);
    writeFileSync(join(dir, "taken.json"), "{}");
    expect(run(["t-1", "--gate", "--json", "--result-file", join(dir, "taken.json")]).stderr).toContain("already exists");
    expect(run(["t-1", "--gate", "--json", "--result-file", join(dir, "nope", "r.json")]).stderr).toContain("folder does not exist");
    mkdirSync(join(dir, "ok"));
  });

  test("a flag missing its value exits 2", () => {
    expect(run(["t-1", "--session"]).status).toBe(2);
  });
});
