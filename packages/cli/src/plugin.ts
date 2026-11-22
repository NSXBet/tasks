/**
 * `tk plugin install claude [--source <path|owner/repo>] [--yes] [--json]` —
 * wires the tk Claude Code plugin (the review wake, `plugins/claude`) into
 * Claude Code: `claude plugin marketplace add <source>` then
 * `claude plugin install tk@tk`. Without `--yes` (or without `claude` on
 * PATH) it only prints the two commands.
 *
 * Source: `--source`, else this checkout when it carries
 * `.claude-plugin/marketplace.json` (a source run), else `gastownhall/tasks`
 * (a compiled binary has no checkout).
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { booleanFlag, stringFlag, type ParsedArgs } from "./args.js";
import { green, output } from "./presentation.js";

export const PLUGIN_ID = "tk@tk";
const DEFAULT_REMOTE = "gastownhall/tasks";

/** The marketplace source: the explicit flag, else the checkout `moduleDir` sits in, else the GitHub repo. */
export const pluginSource = (explicit: string | undefined, moduleDir: string): string => {
  if (explicit !== undefined && explicit !== "") return /^[\w.-]+\/[\w.-]+$/.test(explicit) && !existsSync(explicit) ? explicit : resolve(explicit);
  const checkout = resolve(moduleDir, "..", "..", "..");
  return existsSync(join(checkout, ".claude-plugin", "marketplace.json")) ? checkout : DEFAULT_REMOTE;
};

export const pluginCommands = (source: string): readonly (readonly string[])[] => [
  ["claude", "plugin", "marketplace", "add", source],
  ["claude", "plugin", "install", PLUGIN_ID],
];

const shellWord = (word: string): string => (/^[\w@./:=+-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`);

export async function runPluginInstall(args: ParsedArgs, json: boolean, moduleDir: string, fail: (message: string) => never): Promise<void> {
  const [, sub, target] = args.positionals;
  if (sub !== "install" || target !== "claude") fail("usage: tk plugin install claude [--source <path|owner/repo>] [--yes] [--json]");
  const source = pluginSource(stringFlag(args, "source"), moduleDir);
  const commands = pluginCommands(source);
  const printed = commands.map((argv) => argv.map(shellWord).join(" "));
  const available = Bun.which("claude") !== null;
  if (!booleanFlag(args, "yes") || !available) {
    const reason = !available ? "claude is not on PATH" : "pass --yes to run them";
    if (json) output({ installed: false, source, commands: printed, reason }, true);
    else console.log(`${reason}; run:\n${printed.map((line) => `  ${line}`).join("\n")}\nthen /reload-plugins in a running Claude Code session.`);
    return;
  }
  const results: { command: string; exitCode: number; output: string }[] = [];
  for (const [index, argv] of commands.entries()) {
    const run = Bun.spawnSync([...argv], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const text = `${new TextDecoder().decode(run.stdout)}${new TextDecoder().decode(run.stderr)}`.trim();
    results.push({ command: printed[index]!, exitCode: run.exitCode, output: text });
    // Re-adding a marketplace that is already there is not a failure worth stopping for; the install is what matters.
    if (run.exitCode !== 0 && index === commands.length - 1) {
      fail(`${printed[index]} failed (exit ${run.exitCode}): ${text}`);
    }
  }
  if (json) output({ installed: true, source, commands: printed, results }, true);
  else console.log(`${green("✓ Installed")} ${PLUGIN_ID} from ${source}\nRun /reload-plugins in a running Claude Code session to pick it up.`);
}
