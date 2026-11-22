/**
 * The annotator's "terminal text" surface (herdr-annotate's terminal capture):
 * read-only capture of a pane's text through the multiplexer's own CLI, then
 * the text is annotated as one code block.
 *
 * - cmux  (`CMUX_SURFACE_ID` / `CMUX_WORKSPACE_ID`): `cmux read-screen --scrollback --lines N [--surface <ref>]`
 * - herdr (`HERDR_ENV`): `herdr pane read <pane> --source recent --lines N --format text` (pane: `--surface` or `HERDR_PANE_ID`)
 * - tmux  (`TMUX`): `tmux capture-pane -p -S -N [-t <ref>]`
 *
 * The capture is kept (`<tasksDir>/terminal/<name>.txt`) next to the notes,
 * whose thread path is `tk:terminal:<ref>:<timestamp>`: their quote anchors
 * resolve against that exact text later.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Multiplexer = "cmux" | "herdr" | "tmux";

export const DEFAULT_TERMINAL_LINES = 500;

export interface CaptureRequest {
  readonly surface: string | null;
  readonly lines: number;
  readonly backend?: Multiplexer | null;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export interface CaptureCommand {
  readonly backend: Multiplexer;
  readonly argv: readonly string[];
  /** The pane the text comes from (`current` when the multiplexer's default applies). */
  readonly ref: string;
}

export type CaptureRunner = (argv: readonly string[]) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>;

const set = (value: string | undefined): boolean => value !== undefined && value !== "";

/** The multiplexer around us, by environment: cmux, then herdr, then tmux. */
export const detectMultiplexer = (env: CaptureRequest["env"]): Multiplexer | null =>
  set(env["CMUX_SURFACE_ID"]) || set(env["CMUX_WORKSPACE_ID"]) ? "cmux"
  : set(env["HERDR_ENV"]) ? "herdr"
  : set(env["TMUX"]) ? "tmux"
  : null;

export const captureCommand = (request: CaptureRequest): CaptureCommand | { readonly error: string } => {
  const backend = request.backend ?? detectMultiplexer(request.env);
  if (backend === null) return { error: "no terminal multiplexer found (set up cmux, herdr or tmux, or pass --backend)" };
  const lines = String(request.lines);
  if (backend === "cmux") {
    const surface = request.surface ?? request.env["CMUX_SURFACE_ID"] ?? null;
    return { backend, ref: surface ?? "current", argv: ["cmux", "read-screen", ...(request.surface === null ? [] : ["--surface", request.surface]), "--scrollback", "--lines", lines] };
  }
  if (backend === "herdr") {
    const pane = request.surface ?? request.env["HERDR_PANE_ID"] ?? null;
    if (pane === null) return { error: "herdr needs the pane to read: --surface <pane id>" };
    return { backend, ref: pane, argv: ["herdr", "pane", "read", pane, "--source", "recent", "--lines", lines, "--format", "text"] };
  }
  const target = request.surface ?? null;
  return { backend, ref: target ?? request.env["TMUX_PANE"] ?? "current", argv: ["tmux", "capture-pane", "-p", ...(target === null ? [] : ["-t", target]), "-S", `-${lines}`] };
};

/** Runs a command read-only (no shell), capturing its output. */
export const spawnRunner: CaptureRunner = async (argv) => {
  try {
    const child = Bun.spawn([...argv], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, stdout, stderr };
  } catch (cause) {
    return { code: 127, stdout: "", stderr: cause instanceof Error ? cause.message : String(cause) };
  }
};

export interface TerminalCapture {
  readonly backend: Multiplexer;
  readonly ref: string;
  readonly text: string;
  /** Seconds-resolution UTC stamp, `20261122T101500Z`. */
  readonly stamp: string;
  /** The thread placement of this capture's notes. */
  readonly path: string;
  readonly name: string;
}

const safe = (value: string): string => value.replace(/[^A-Za-z0-9_.-]+/g, "-");
export const terminalPath = (ref: string, stamp: string): string => `tk:terminal:${ref}:${stamp}`;

export const captureTerminal = async (
  request: CaptureRequest,
  run: CaptureRunner = spawnRunner,
  now: Date = new Date(),
): Promise<{ readonly ok: true; readonly capture: TerminalCapture } | { readonly ok: false; readonly error: string }> => {
  const command = captureCommand(request);
  if ("error" in command) return { ok: false, error: command.error };
  const result = await run(command.argv);
  if (result.code !== 0) return { ok: false, error: `${command.argv.join(" ")} failed (${result.code}): ${result.stderr.trim() || "no output"}` };
  const text = result.stdout.replace(/\r\n/g, "\n").replace(/\s+$/, "");
  if (text === "") return { ok: false, error: `${command.backend} pane ${command.ref} has no text to annotate` };
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return { ok: true, capture: { backend: command.backend, ref: command.ref, text, stamp, path: terminalPath(command.ref, stamp), name: `terminal ${command.ref} (${stamp})` } };
};

/** The capture as a markdown document: one fenced code block (the fence outgrows any backticks inside). */
export const terminalSource = (text: string): string => {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
};

/** Keeps the captured text beside the workspace's tasks so anchors can be re-resolved later. */
export const saveCapture = (tasksDir: string, capture: TerminalCapture): string => {
  const dir = join(tasksDir, "terminal");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${safe(capture.ref)}-${capture.stamp}.txt`);
  writeFileSync(file, capture.text + "\n");
  return file;
};
