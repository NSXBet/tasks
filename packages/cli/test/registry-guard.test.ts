import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listWorkspaces, registryPath } from "@tasks/surface";

const executable = join(import.meta.dir, "../src/tk.ts");
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

/** Fingerprint of the REAL registry (the one a developer's tk uses), safe when it doesn't exist. */
const realRegistry = (): string => {
  const path = registryPath({ ...process.env, TK_STATE_DIR: undefined });
  return existsSync(path) ? `${statSync(path).mtimeMs}:${readFileSync(path, "utf8")}` : "absent";
};

describe("test isolation guard", () => {
  it("a spawned tk child with no explicit env writes the preload's temp registry, never the real one", async () => {
    const state = process.env["TK_STATE_DIR"];
    expect(state).toBeTruthy();
    expect(state!.startsWith(realRegistryDirGuard())).toBe(false);
    const before = realRegistry();
    const dir = mkdtempSync(join(tmpdir(), "tk-guard-")); dirs.push(dir);
    // Deliberately no `env`: the case that used to fall back to Bun's original environment.
    for (const args of [["init", "--prefix", "g"], ["list"]]) {
      expect(Bun.spawnSync([process.execPath, executable, "-C", dir, ...args], { stdout: "pipe", stderr: "pipe" }).exitCode).toBe(0);
    }
    expect(realRegistry()).toBe(before);
    expect((await listWorkspaces()).map((w) => w.path)).toContain(dir);
  });
});

const realRegistryDirGuard = (): string => registryPath({ ...process.env, TK_STATE_DIR: undefined }).replace(/workspaces\.json$/, "");
