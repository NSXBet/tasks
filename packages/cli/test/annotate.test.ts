import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { annotateCommand, detectMux, herdrPaneId, openBeside, shellLine, type Runner } from "../src/annotate";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const dirs: string[] = [];
const tmp = (): string => { const value = realpathSync(mkdtempSync(join(tmpdir(), "tk-annot-"))); dirs.push(value); return value; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const STATE = realpathSync(mkdtempSync(join(tmpdir(), "tk-st-")));
const RUNTIME = realpathSync(mkdtempSync(join(tmpdir(), "tkr-")));
afterAll(() => { rmSync(STATE, { recursive: true, force: true }); rmSync(RUNTIME, { recursive: true, force: true }); });

const OPTIONS = { runtime: ["bun", "/x/main.tsx"], target: "/w/plan.md", task: "t-1", workspace: "/w", gate: true, session: "sid-1", json: true, requireApproval: true, resultFile: "/tmp/d.json" } as const;

describe("tk annotate: planning", () => {
  it("detects cmux first, then herdr, then tmux, else print; a missing binary skips a multiplexer", () => {
    const all = (): boolean => true;
    expect(detectMux({ CMUX_WORKSPACE_ID: "w", HERDR_ENV: "1", TMUX: "x" }, all)).toBe("cmux");
    expect(detectMux({ CMUX_SURFACE_ID: "s" }, all)).toBe("cmux");
    expect(detectMux({ HERDR_ENV: "1", TMUX: "x" }, all)).toBe("herdr");
    expect(detectMux({ TMUX: "x" }, all)).toBe("tmux");
    expect(detectMux({}, all)).toBe("print");
    expect(detectMux({ CMUX_WORKSPACE_ID: "w", TMUX: "x" }, (name) => name === "tmux")).toBe("tmux");
    expect(detectMux({ HERDR_ENV: "0" }, all)).toBe("print");
  });

  it("builds the annotator command with the gate flags", () => {
    expect(annotateCommand(OPTIONS)).toEqual(["bun", "/x/main.tsx", "annotate", "/w/plan.md", "--task", "t-1", "--gate", "--session", "sid-1", "--json", "--require-approval", "--result-file", "/tmp/d.json", "/w"]);
    expect(annotateCommand({ ...OPTIONS, task: null, gate: false, session: null, json: false, requireApproval: false, resultFile: null })).toEqual(["bun", "/x/main.tsx", "annotate", "/w/plan.md", "/w"]);
    expect(shellLine(["a b", "it's", "plain"])).toBe("'a b' 'it'\\''s' plain");
  });
});

describe("tk annotate: opening beside the agent (a fake multiplexer runner)", () => {
  const argv = annotateCommand(OPTIONS);
  const recorder = (outputs: Record<string, { exitCode?: number; stdout?: string }> = {}): { run: Runner; calls: string[][] } => {
    const calls: string[][] = [];
    return { calls, run: async (step) => { calls.push([...step]); const out = outputs[`${step[0]} ${step[1]} ${step[2]}`] ?? {}; return { exitCode: out.exitCode ?? 0, stdout: out.stdout ?? "", stderr: "" }; } };
  };

  it("cmux: a split of the caller's surface that does not take focus", async () => {
    const { run, calls } = recorder();
    const result = await openBeside({ mux: "cmux", argv, cwd: "/w", env: {}, direction: "right", run });
    expect(result.opened).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.slice(0, 3)).toEqual(["cmux", "new-split", "right"]);
    expect(calls[0]).toContain("--focus");
    expect(calls[0]![calls[0]!.indexOf("--focus") + 1]).toBe("false");
    expect(calls[0]![calls[0]!.indexOf("--command") + 1]).toBe(`cd /w && ${shellLine(argv)}`);
  });

  it("herdr: split the caller's pane without focus, then run the command in the new pane", async () => {
    const { run, calls } = recorder({ "herdr pane split": { stdout: JSON.stringify({ result: { pane: { pane_id: "p-9" } } }) } });
    const result = await openBeside({ mux: "herdr", argv, cwd: "/w", env: { HERDR_PANE_ID: "p-1" }, direction: "down", run });
    expect(result.opened).toBe(true);
    expect(calls[0]).toEqual(["herdr", "pane", "split", "--pane", "p-1", "--direction", "down", "--cwd", "/w", "--no-focus"]);
    expect(calls[1]).toEqual(["herdr", "pane", "run", "p-9", shellLine(argv)]);
    expect(herdrPaneId("not json")).toBeNull();
  });

  it("herdr: no pane id in the split's output is reported, nothing runs", async () => {
    const { run, calls } = recorder({ "herdr pane split": { stdout: "{}" } });
    const result = await openBeside({ mux: "herdr", argv, cwd: "/w", env: {}, direction: "right", run });
    expect(result.opened).toBe(false);
    expect(result.error).toContain("no pane id");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("--current");
  });

  it("tmux: a detached split of the caller's pane in its cwd", async () => {
    const { run, calls } = recorder();
    const result = await openBeside({ mux: "tmux", argv, cwd: "/w", env: { TMUX_PANE: "%3" }, direction: "right", run });
    expect(result.opened).toBe(true);
    expect(calls[0]).toEqual(["tmux", "split-window", "-d", "-h", "-t", "%3", "-c", "/w", shellLine(argv)]);
  });

  it("print: runs nothing and returns the command; a failing multiplexer reports its error", async () => {
    const { run, calls } = recorder();
    const printed = await openBeside({ mux: "print", argv, cwd: "/w", env: {}, direction: "right", run });
    expect(printed).toMatchObject({ opened: false, command: shellLine(argv) });
    expect(calls).toHaveLength(0);
    const bad = recorder({ "tmux split-window -d": { exitCode: 1 } });
    const failed = await openBeside({ mux: "tmux", argv, cwd: "/w", env: {}, direction: "right", run: bad.run });
    expect(failed.opened).toBe(false);
    expect(failed.error).toContain("tmux split-window failed");
  });
});

describe("tk annotate: the command (a fake cmux on PATH, never a real terminal)", () => {
  const setup = (): { root: string; id: string; fakeBin: string; log: string; env: Record<string, string> } => {
    const root = tmp();
    const hermetic = { CLAUDE_CODE_SESSION_ID: "", TK_SESSION: "", TK_HARNESS: "", NO_COLOR: "1", TK_STATE_DIR: STATE, TK_RUNTIME_DIR: RUNTIME };
    const base = { ...process.env, ...hermetic } as Record<string, string>;
    const init = Bun.spawnSync([process.execPath, executable, "-C", root, "init", "--prefix", "an", "--json"], { env: base, stdout: "pipe", stderr: "pipe" });
    expect(init.exitCode, new TextDecoder().decode(init.stderr)).toBe(0);
    const created = Bun.spawnSync([process.execPath, executable, "-C", root, "create", "review my plan", "--json"], { env: base, stdout: "pipe", stderr: "pipe" });
    const id = (JSON.parse(new TextDecoder().decode(created.stdout)) as { id: string }).id;
    const fakeBin = join(tmp(), "bin");
    mkdirSync(fakeBin);
    const log = join(tmp(), "calls.log");
    writeFileSync(join(fakeBin, "cmux"), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> "${log}"; done\nprintf -- '--\\n' >> "${log}"\n`);
    chmodSync(join(fakeBin, "cmux"), 0o755);
    // A PATH holding only the fake binary (plus bun's directory): no real multiplexer can be found.
    const env = { ...base, PATH: `${fakeBin}:${join(process.execPath, "..")}:/usr/bin:/bin`, CMUX_WORKSPACE_ID: "workspace:1", TMUX: "", HERDR_ENV: "" };
    return { root, id, fakeBin, log, env };
  };
  const run = (root: string, env: Record<string, string>, args: readonly string[]) => {
    const result = Bun.spawnSync([process.execPath, executable, "-C", root, ...args], { env, stdout: "pipe", stderr: "pipe" });
    return { stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr), status: result.exitCode };
  };

  it("opens a gated annotator through cmux and returns at once", () => {
    const { root, id, log, env } = setup();
    const result = run(root, env, ["annotate", id, "--gate", "--session", "sid-9"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Opened the annotator beside you (cmux, gated)");
    expect(result.stdout).toContain("End your turn now");
    const calls = readFileSync(log, "utf8").split("--\n").filter((chunk) => chunk !== "").map((chunk) => chunk.split("\n").filter((line) => line !== ""));
    expect(calls).toHaveLength(1);
    const args = calls[0]!;
    expect(args.slice(0, 2)).toEqual(["new-split", "right"]);
    expect(args[args.indexOf("--focus") + 1]).toBe("false");
    const command = args[args.indexOf("--command") + 1]!;
    expect(command).toContain(" annotate ");
    expect(command).toContain(`${id} --gate --session sid-9`);
    expect(command).toContain(root);
  });

  it("takes the session from CLAUDE_CODE_SESSION_ID and honors --mux print without running anything", () => {
    const { root, id, log, env } = setup();
    const result = run(root, { ...env, CLAUDE_CODE_SESSION_ID: "from-env" }, ["annotate", id, "--mux", "print"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Run this in a terminal beside the agent");
    expect(result.stdout).toContain("--session from-env");
    expect(existsSync(log)).toBe(false);
  });

  it("--last and --terminal pass main's annotator targets through", () => {
    const { root, id, env } = setup();
    const last = run(root, env, ["annotate", "--last", "--session", "s-1", "--task", id, "--mux", "print"]);
    expect(last.status, last.stderr).toBe(0);
    expect(last.stdout).toContain(`annotate --last --session s-1 --task ${id}`);
    const terminal = run(root, env, ["annotate", "--terminal", "--task", id, "--lines", "50", "--mux", "print"]);
    expect(terminal.status, terminal.stderr).toBe(0);
    expect(terminal.stdout).toContain(`annotate --terminal --lines 50 --task ${id}`);
    expect(run(root, env, ["annotate", "--terminal", "--mux", "print"]).stderr).toContain("--task");
  });

  it("prints the command when no multiplexer is around", () => {
    const { root, id, env } = setup();
    const result = run(root, { ...env, CMUX_WORKSPACE_ID: "", PATH: `${join(process.execPath, "..")}:/usr/bin:/bin` }, ["annotate", id, "--gate", "--session", "s"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("No terminal multiplexer found");
    expect(result.stdout).toContain("--gate --session s");
  });

  it("refuses bad input: a gate with nowhere to deliver, strict flags without --gate --json, an unknown target, an existing result file", () => {
    const { root, id, env } = setup();
    expect(run(root, env, ["annotate", id, "--gate"]).stderr).toContain("name the session");
    expect(run(root, env, ["annotate", id, "--result-file", join(root, "r.json")]).stderr).toContain("require --gate --json");
    expect(run(root, env, ["annotate", "nope-1", "--session", "s"]).stderr).toContain("no such task or file");
    writeFileSync(join(root, "r.json"), "{}");
    expect(run(root, env, ["annotate", id, "--gate", "--json", "--result-file", join(root, "r.json")]).stderr).toContain("already exists");
    expect(run(root, env, ["annotate", id, "--mux", "zellij"]).stderr).toContain("--mux must be one of");
  });
});
