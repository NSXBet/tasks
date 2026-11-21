import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// Guard for tasks-m9sh: a suite run must never reach the user's live daemon.
// The "user" is simulated by a TMPDIR of its own (the default socket home when
// TK_RUNTIME_DIR is unset); the daemon test file then runs as a child bun test
// with that same TMPDIR and no runtime overrides, exactly like a developer
// running `bun test` while their real daemon is up.
const executable = join(import.meta.dir, "../src/tk.ts");
const root = join(import.meta.dir, "../../..");
const fakeHome = mkdtempSync("/tmp/tkg-"); // short: unix socket paths cap at ~104 bytes
const project = mkdtempSync(join(fakeHome, "ws-"));
const liveEnv = (): Record<string, string> => {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), TMPDIR: fakeHome, NO_COLOR: "1" };
  for (const key of ["TK_RUNTIME_DIR", "TKD_SOCKET", "TK_WEB_PORT"]) delete env[key];
  return env;
};
const tk = (...args: string[]) => Bun.spawnSync([process.execPath, executable, "-C", project, ...args], { stdout: "pipe", stderr: "pipe", env: liveEnv() });
const text = (value: Uint8Array): string => new TextDecoder().decode(value);

afterAll(() => { tk("daemon", "stop"); rmSync(fakeHome, { recursive: true, force: true }); });

describe("test isolation from the live daemon", () => {
  it("leaves a running daemon on the user's runtime dir untouched when the daemon CLI tests run", async () => {
    mkdirSync(project, { recursive: true });
    expect(tk("init", "--json").exitCode).toBe(0);
    const started = JSON.parse(text(tk("daemon", "start", "--json").stdout)) as { pid: number };
    const status = (): { running: boolean; pid?: number } => JSON.parse(text(tk("daemon", "status", "--json").stdout));
    for (let i = 0; i < 60 && !status().running; i++) await Bun.sleep(250);
    expect(status()).toMatchObject({ running: true, pid: started.pid });

    const run = Bun.spawnSync([process.execPath, "test", "--timeout", "60000", "packages/cli/test/daemon.test.ts"], { cwd: root, stdout: "pipe", stderr: "pipe", env: liveEnv() });
    expect(text(run.stderr) + text(run.stdout), "inner daemon tests").toContain(" 0 fail");

    expect(status()).toMatchObject({ running: true, pid: started.pid });
  }, 180_000);
});
