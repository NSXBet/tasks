/**
 * `tk annotate <file|task> [--gate] [--session <sid>]` — for agents: opens the
 * TUI annotator beside the calling agent and returns at once; the agent then
 * ends its turn (it must not wait or poll) and the notes / decision arrive as
 * its next prompt through the review wake. Copied from plannotator-tui's
 * `herdr open` launcher, with more multiplexers:
 *
 * - cmux (`CMUX_WORKSPACE_ID` / `CMUX_SURFACE_ID`): `cmux new-split <dir> --command <cmd> --focus false`,
 *   a split of the caller's own surface in its workspace; focus stays with the agent;
 * - herdr (`HERDR_ENV=1`): `herdr pane split --pane <caller> --direction <right|down> --no-focus`,
 *   then `herdr pane run <new pane> <cmd>`;
 * - tmux (`TMUX`): `tmux split-window -d -h|-v -t <caller pane> -c <cwd> <cmd>`;
 * - otherwise the command is printed for the person to run.
 *
 * Pure planning here (`detectMux`, `planOpen`, `annotateCommand`); the one
 * process-touching function takes a runner, so tests drive a fake one.
 */

export type Mux = "cmux" | "herdr" | "tmux" | "print";
export const MUXES: readonly Mux[] = ["cmux", "herdr", "tmux", "print"];
export type Direction = "right" | "down";

export interface RunOutput { readonly exitCode: number; readonly stdout: string; readonly stderr: string }
export type Runner = (argv: readonly string[]) => Promise<RunOutput>;

type Env = Readonly<Record<string, string | undefined>>;

/** The multiplexer the caller sits in: cmux first (the person's), then herdr, then tmux; `print` when none. */
export const detectMux = (env: Env, hasBin: (name: string) => boolean): Mux => {
  const set = (name: string): boolean => (env[name] ?? "") !== "";
  if ((set("CMUX_WORKSPACE_ID") || set("CMUX_SURFACE_ID")) && hasBin("cmux")) return "cmux";
  if (env["HERDR_ENV"] === "1" && hasBin("herdr")) return "herdr";
  if (set("TMUX") && hasBin("tmux")) return "tmux";
  return "print";
};

/** POSIX single-quoting: safe to paste into a shell. */
export const shellQuote = (word: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);
export const shellLine = (argv: readonly string[]): string => argv.map(shellQuote).join(" ");

export interface AnnotateOptions {
  /** `bun <path to the tui entry>`. */
  readonly runtime: readonly string[];
  /** A file path (absolute) or a task id. */
  readonly target: string;
  readonly task: string | null;
  readonly workspace: string;
  readonly gate: boolean;
  readonly session: string | null;
  readonly json: boolean;
  readonly requireApproval: boolean;
  /** Absolute. */
  readonly resultFile: string | null;
}

/** The command the pane runs: `tk-tui annotate …` with the gate flags. */
export const annotateCommand = (options: AnnotateOptions): string[] => [
  ...options.runtime,
  "annotate",
  options.target,
  ...(options.task === null ? [] : ["--task", options.task]),
  ...(options.gate ? ["--gate"] : []),
  ...(options.session === null ? [] : ["--session", options.session]),
  ...(options.json ? ["--json"] : []),
  ...(options.requireApproval ? ["--require-approval"] : []),
  ...(options.resultFile === null ? [] : ["--result-file", options.resultFile]),
  options.workspace,
];

export interface OpenResult {
  readonly mux: Mux;
  /** The command line (shell-quoted) the annotator runs, for `print` or a manual retry. */
  readonly command: string;
  readonly opened: boolean;
  /** The multiplexer commands run, in order (argv each). */
  readonly steps: readonly (readonly string[])[];
  readonly error?: string;
}

/** `result.pane.pane_id`-ish: the first string under a key named like a pane id in herdr's JSON. */
export const herdrPaneId = (stdout: string): string | null => {
  const find = (value: unknown): string | null => {
    if (typeof value !== "object" || value === null) return null;
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if ((key === "pane_id" || key === "id") && typeof inner === "string" && inner !== "") return inner;
    }
    for (const inner of Object.values(value as Record<string, unknown>)) {
      const found = find(inner);
      if (found !== null) return found;
    }
    return null;
  };
  try { return find(JSON.parse(stdout)); } catch { return null; }
};

/** Opens the annotator beside the caller in `mux` (never stealing focus); `print` runs nothing. */
export const openBeside = async (input: { readonly mux: Mux; readonly argv: readonly string[]; readonly cwd: string; readonly env: Env; readonly direction: Direction; readonly run: Runner }): Promise<OpenResult> => {
  const { mux, argv, cwd, env, direction, run } = input;
  const command = shellLine(argv);
  const steps: string[][] = [];
  const exec = async (step: string[]): Promise<RunOutput> => { steps.push(step); return run(step); };
  const failed = (output: RunOutput, what: string): OpenResult => ({ mux, command, opened: false, steps, error: `${what} failed (exit ${output.exitCode})${output.stderr.trim() === "" ? "" : `: ${output.stderr.trim().split("\n")[0]}`}` });
  if (mux === "print") return { mux, command, opened: false, steps };
  if (mux === "cmux") {
    // A split of the caller's own surface (cmux defaults to $CMUX_SURFACE_ID / $CMUX_WORKSPACE_ID); --focus false keeps the agent focused.
    const output = await exec(["cmux", "new-split", direction, "--command", `cd ${shellQuote(cwd)} && ${command}`, "--focus", "false"]);
    return output.exitCode === 0 ? { mux, command, opened: true, steps } : failed(output, "cmux new-split");
  }
  if (mux === "tmux") {
    const target = env["TMUX_PANE"] ?? "";
    const output = await exec(["tmux", "split-window", "-d", direction === "right" ? "-h" : "-v", ...(target === "" ? [] : ["-t", target]), "-c", cwd, command]);
    return output.exitCode === 0 ? { mux, command, opened: true, steps } : failed(output, "tmux split-window");
  }
  const pane = env["HERDR_PANE_ID"] ?? "";
  const split = await exec(["herdr", "pane", "split", ...(pane === "" ? ["--current"] : ["--pane", pane]), "--direction", direction, "--cwd", cwd, "--no-focus"]);
  if (split.exitCode !== 0) return failed(split, "herdr pane split");
  const created = herdrPaneId(split.stdout);
  if (created === null) return { mux, command, opened: false, steps, error: "herdr pane split printed no pane id" };
  const ran = await exec(["herdr", "pane", "run", created, command]);
  return ran.exitCode === 0 ? { mux, command, opened: true, steps } : failed(ran, "herdr pane run");
};
