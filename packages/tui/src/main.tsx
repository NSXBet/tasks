import { createCliRenderer } from "@opentui/core";
import { createRoot, useKeyboard } from "@opentui/react";
import { recordWorkspace, rootFrom } from "@tasks/surface";
import { readWorkspaceConfig } from "@tasks/workspace";
import { App } from "./app/App.js";
import { bootSink, resolveTarget, type BootSlots } from "./app/routes.js";
import { daemonInboxSource } from "./inbox.js";
import { openTuiStore, parseImageSize, resolveImageSize, type ImageSize } from "./store.js";
import { annotateLaunch, lastReplyLaunch } from "./annotate/launch.js";
import { DEFAULT_TERMINAL_LINES, captureTerminal, saveCapture, type Multiplexer, type TerminalCapture } from "./annotate/terminal.js";

/**
 * tk-tui entry: owns renderer lifecycle, store lifetime, and global keys
 * (ctrl+c/ctrl+q quit). Usage: `bun packages/tui/src/main.tsx [workspace-root] [--image-size WxH] [tk://…]`,
 * or `… annotate <file|task> [--task <id>] [workspace-root]` to open the annotator, or `… annotate --last [--session <sid>] [--task <id>]` for the agent's last reply.
 * Without an argument the workspace is discovered from cwd like the tk CLI;
 * the image flag overrides the workspace's `tuiImage` config key.
 */

const args = process.argv.slice(2);
const flagIndex = args.indexOf("--image-size");
let sizeFlag: ImageSize | null = null;
if (flagIndex !== -1) {
  const value = args.splice(flagIndex, 2)[1];
  const parsed = value === undefined ? null : parseImageSize(value);
  if (parsed === null) {
    process.stderr.write(
      value === undefined
        ? "--image-size requires a WxH value\n"
        : `invalid --image-size "${value}"; expected WxH, e.g. 36x14\n`,
    );
    process.exit(2);
  }
  sizeFlag = parsed;
}

// Boot deep link: any argv value shaped `tk://…` is pulled out, resolved
// before render, and handed to App as initial-state slots. An unknown route
// fails loudly here — the UI never boots into a broken address. A resolvable
// route naming an absent issue still boots (App toasts after first fetch).
const linkIndex = args.findIndex((arg) => arg.startsWith("tk://"));
let boot: BootSlots | null = null;
if (linkIndex !== -1) {
  const query = args.splice(linkIndex, 1)[0]!;
  const resolved = resolveTarget(query);
  if (resolved.ok) {
    const { sink, slots } = bootSink();
    resolved.target.apply(sink);
    boot = slots;
  } else {
    process.stderr.write(`tk tui: ${resolved.error}\n`);
    process.exit(2);
  }
}

// `tk-tui annotate <file|task> [--task <id>]`: boots straight into the annotator (resolved once the store is open).
let annotate: { readonly arg: string | undefined; readonly task: string | null; readonly last: { readonly session: string | null } | null } | null = null;
// `tk-tui annotate --last [--session <sid>] [--task <id>]`: the agent's last reply, from its transcript.
// `--terminal [--surface <ref>] [--lines N] [--backend cmux|herdr|tmux] --task <id>`: captures a pane's text first.
let terminalCapture: TerminalCapture | null = null;
let terminalTask: string | null = null;
if (args[0] === "annotate") {
  args.shift();
  const take = (flag: string): string | null => {
    const at = args.indexOf(flag);
    return at === -1 ? null : args.splice(at, 2)[1] ?? null;
  };
  const task = take("--task");
  const terminalAt = args.indexOf("--terminal");
  if (terminalAt !== -1) {
    args.splice(terminalAt, 1);
    const surface = take("--surface");
    const lines = Number(take("--lines") ?? DEFAULT_TERMINAL_LINES);
    const backend = take("--backend");
    if (task === null || !Number.isInteger(lines) || lines < 1 || (backend !== null && backend !== "cmux" && backend !== "herdr" && backend !== "tmux")) {
      process.stderr.write("usage: tk-tui annotate --terminal [--surface <ref>] [--lines N] [--backend cmux|herdr|tmux] --task <id>\n");
      process.exit(2);
    }
    const captured = await captureTerminal({ surface, lines, backend: backend as Multiplexer | null, env: process.env });
    if (!captured.ok) {
      process.stderr.write(`tk tui: ${captured.error}\n`);
      process.exit(2);
    }
    terminalCapture = captured.capture;
    terminalTask = task;
  } else {
    const lastAt = args.indexOf("--last");
    if (lastAt !== -1) args.splice(lastAt, 1);
    const session = take("--session");
    annotate = { arg: args.shift(), task, last: lastAt === -1 ? null : { session } };
  }

}

const rootArg = args[0];
const discovered = rootArg !== undefined ? rootArg : await rootFrom(process.cwd());
if (discovered !== null) await recordWorkspace(discovered);
if (discovered === null) {
  process.stderr.write("no tasks workspace found; run tk init\n");
  process.exit(2);
}

const store = await openTuiStore(discovered);
if (annotate !== null) {
  const board = await store.loadBoard();
  const launch = annotate.last !== null
    ? lastReplyLaunch({ session: annotate.last.session, task: annotate.task, issues: board.issues })
    : annotateLaunch({ ...annotate, issues: board.issues, root: store.surface.store.root, cwd: process.cwd() });
  const resolved = launch.ok ? resolveTarget(launch.link) : null;
  if (!launch.ok || resolved === null || !resolved.ok) {
    process.stderr.write(`tk tui: ${!launch.ok ? launch.error : resolved !== null && !resolved.ok ? resolved.error : "annotate failed"}\n`);
    await store.close();
    process.exit(2);
  }
  const { sink, slots } = bootSink();
  resolved.target.apply(sink);
  boot = slots;
}
if (terminalCapture !== null && terminalTask !== null) {
  const board = await store.loadBoard();
  if (!board.issues.some((issue) => issue.id === terminalTask)) {
    process.stderr.write(`tk tui: unknown task ${terminalTask}\n`);
    await store.close();
    process.exit(2);
  }
  saveCapture(store.surface.store.tasksDir, terminalCapture);
  const { sink, slots } = bootSink();
  sink.openAnnotate({ issueId: terminalTask, path: terminalCapture.path, terminal: { name: terminalCapture.name, text: terminalCapture.text } });
  boot = slots;
}
const config = await readWorkspaceConfig(store.surface.store.tasksDir);
const imageSize = resolveImageSize(sizeFlag, config.tuiImage);
const renderer = await createCliRenderer({ exitOnCtrlC: false, screenMode: "alternate-screen", useMouse: true });
const actor = process.env["USER"] ?? "unknown";
/** The Inbox's cross-project data: connects to the daemon lazily, on first entry into the view. */
const inboxSource = daemonInboxSource();

/** Renderer ownership: destroy the store first, then the renderer, on every exit path. */
const shutdown = async (): Promise<void> => {
  try { inboxSource.close(); } catch { /* never connected */ }
  try { await store.close(); } catch { /* already closed */ }
  renderer.destroy();
};
const quit = (): void => { process.exitCode = 0; void shutdown(); };

const GlobalKeys = (): null => {
  useKeyboard((key) => {
    if ((key.name === "q" && key.ctrl) || (key.name === "c" && key.ctrl)) quit();
  });
  return null;
};

try {
  createRoot(renderer).render(
    <>
      <GlobalKeys />
      <App store={store} inboxSource={inboxSource} actor={actor} onQuit={quit} imageSize={imageSize} boot={boot} />
    </>,
  );
} catch (cause) {
  process.stderr.write(`${cause instanceof Error ? cause.message : String(cause)}\n`);
  await shutdown();
  process.exit(1);
}