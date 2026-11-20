/**
 * `tk skill` — emit, locate, or install the tasks agent skill.
 *
 * The skill is the authoritative machine-facing workflow for this CLI: the
 * shipped SKILL.md documents the command surface, attachment/plan/evidence
 * semantics, and common remedies. The file is embedded in the build
 * (assets.ts), so a compiled binary carries it. `tk skill path` returns a
 * stable filesystem location (agents resolve it again after upgrades) — the
 * source file in a checkout, a copy extracted to the user cache dir from a
 * binary; `tk skill install`
 * copies the skill directory into a standard skills root — pick the agent
 * with `--tool` (default `agents`; also `claude`, `omp`, `pi`, `codex`) and
 * the scope with `--local`/`--global`. Each tool keeps its own root layout:
 * project `<repo>/<tool>/skills`, global `~/<tool>/skills` — except omp
 * (`<repo>/.omp/skills`, `~/.omp/agent/skills`) and pi
 * (`~/.pi/agent/skills`). Copies are real files and do not track `tk`
 * upgrades, so each installed SKILL.md is stamped at install time (the
 * shipped file is never edited): its frontmatter gains
 *
 *     metadata:
 *       tk-version: "<tk app version>"
 *       tk-hash: "<8 hex of the shipped SKILL.md's sha256>"
 *
 * `metadata` is the Agent Skills spec's free-form string map, so Claude Code,
 * Codex, pi and omp loaders read the file unchanged. State is a content
 * question, never a version one: the installed file minus its stamp is hashed
 * and compared with the shipped file — equal is `current` whatever the stamp
 * says; different with a stamp hash that still matches the file is `stale`
 * (an older tk's skill, untouched — safe to replace); different with a stamp
 * hash that does not is `modified` (edited by hand); different with no stamp
 * is `stale` of unknown origin. `tk skill status` reports every known
 * location. Installs replace `current` and untouched `stale` copies freely;
 * `modified` and unstamped ones prompt, and non-interactive runs require
 * `--force`.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { basename, join, resolve } from "node:path";
import { userCacheDir } from "./agent-hooks.js";
import { booleanFlag, stringFlag, type ParsedArgs } from "./args.js";
import { SHIPPED_SKILL } from "./assets.js";
import { BLOCK_TARGETS, computeHash, describeChange, inspectBlockFile } from "./onboard.js";
import { dim, green, red, VERSION, yellow } from "./presentation.js";

const SKILL_FILENAME = "SKILL.md";
/** Slug under the skills root; the install target. */
const SKILL_SLUG = "tasks";
/** Per-agent skills roots: project-local (relative to workspace root) and global (off HOME). */
const SKILL_TOOLS = {
  agents: { project: join(".agents", "skills"), global: join(".agents", "skills") },
  claude: { project: join(".claude", "skills"), global: join(".claude", "skills") },
  omp: { project: join(".omp", "skills"), global: join(".omp", "agent", "skills") },
  pi: { project: join(".pi", "skills"), global: join(".pi", "agent", "skills") },
  codex: { project: join(".codex", "skills"), global: join(".codex", "skills") },
} as const;
export type SkillTool = keyof typeof SKILL_TOOLS;
const SKILL_TOOL_NAMES = Object.keys(SKILL_TOOLS) as readonly SkillTool[];

/** Explicit `--tool <name>` selects the agent whose root receives the copy; default agents. */
const chooseTool = (args: ParsedArgs): SkillTool => {
  const requested = stringFlag(args, "tool") ?? "agents";
  const tool = SKILL_TOOL_NAMES.find((name) => name === requested);
  if (tool === undefined) throw new Error(`unknown --tool '${requested}' (choose: ${SKILL_TOOL_NAMES.join(", ")})`);
  return tool;
};

/** Source tree: packages/cli/src → packages/cli/skills/tasks/SKILL.md. */
const sourceSkillFile = (moduleDir: string): string => resolve(moduleDir, "../skills/tasks", SKILL_FILENAME);

/** Where a compiled binary writes its embedded skill so `tk skill path` names a real file: `<user cache>/tasks/skill/tasks/SKILL.md`. */
export const extractedSkillFile = (): string => join(userCacheDir(), "tasks", "skill", SKILL_SLUG, SKILL_FILENAME);

/**
 * A file on disk holding the shipped skill. The content always comes from
 * the embedded copy (assets.ts); this only answers "where can another
 * process read it". From a source checkout that is the file the embed was
 * read from. A compiled binary has no source tree, so the embedded skill is
 * written to the user cache dir — the same path on every run, rewritten only
 * when the content differs (i.e. after an upgrade).
 */
const locateSkillFile = (moduleDir: string): string => {
  const source = sourceSkillFile(moduleDir);
  if (existsSync(source) && readFileSync(source, "utf8") === SHIPPED_SKILL) return source;
  const file = extractedSkillFile();
  if (existsSync(file) && readFileSync(file, "utf8") === SHIPPED_SKILL) return file;
  mkdirSync(resolve(file, ".."), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, SHIPPED_SKILL);
  renameSync(temp, file);
  return file;
};

const STAMP_VERSION_LINE = /^  tk-version: "([^"\n]*)"\n/m;
const STAMP_HASH_LINE = /^  tk-hash: "([0-9a-f]*)"\n/m;
const FRONTMATTER = /^---\n([\s\S]*?\n)---(\n|$)/;

/** Hash of a shipped (unstamped) SKILL.md: first 8 hex of its sha256, CRLF-normalized — the same form as the AGENTS.md block hash. */
export const skillHash = (shipped: string): string => computeHash(shipped.replace(/\r\n/g, "\n"));

/**
 * Stamps a shipped SKILL.md with the tk version writing it and the hash of
 * the shipped content, as `metadata.tk-version` / `metadata.tk-hash` in the
 * YAML frontmatter (appended as the last key, or added under an existing
 * `metadata:` map). Content without frontmatter is returned unchanged.
 */
export const stampSkill = (shipped: string, version: string = VERSION): string => {
  const text = shipped.replace(/\r\n/g, "\n");
  const front = FRONTMATTER.exec(text);
  if (front === null) return text;
  const lines = `  tk-version: "${version}"\n  tk-hash: "${skillHash(text)}"\n`;
  const head = front[1]!;
  const existing = /^metadata:[ \t]*\n/m.exec(head);
  const stamped = existing === null ? `${head}metadata:\n${lines}` : head.slice(0, existing.index + existing[0].length) + lines + head.slice(existing.index + existing[0].length);
  return `---\n${stamped}---${front[2]}${text.slice(front[0].length)}`;
};

export interface SkillStamp { readonly version: string; readonly hash: string }

/** Reads the install stamp back out of a SKILL.md's frontmatter; null when it carries none. */
export const readSkillStamp = (content: string): SkillStamp | null => {
  const front = FRONTMATTER.exec(content.replace(/\r\n/g, "\n"));
  if (front === null) return null;
  const version = STAMP_VERSION_LINE.exec(front[1]!);
  const hash = STAMP_HASH_LINE.exec(front[1]!);
  if (version === null || hash === null) return null;
  return { version: version[1]!, hash: hash[1]! };
};

/** The inverse of stampSkill: an installed SKILL.md with the stamp removed (and the `metadata:` key with it when the stamp was all it held). */
export const unstampSkill = (content: string): string => {
  const text = content.replace(/\r\n/g, "\n");
  const front = FRONTMATTER.exec(text);
  if (front === null) return text;
  const head = front[1]!.replace(STAMP_VERSION_LINE, "").replace(STAMP_HASH_LINE, "").replace(/^metadata:[ \t]*\n(?![ \t])/m, "");
  return `---\n${head}---${front[2]}${text.slice(front[0].length)}`;
};

export type SkillState = "current" | "stale" | "modified" | "missing";

export interface SkillInspection {
  readonly state: SkillState;
  /** tk version stamped on the installed copy; null when missing or installed before the stamp existed. */
  readonly version: string | null;
  /** True when the copy is provably what some tk shipped (stamp hash matches the file), so replacing it loses nothing. */
  readonly pristine: boolean;
}

/** Classifies the SKILL.md in an installed skill directory against the shipped content. */
export const inspectSkill = (target: string, shipped: string): SkillInspection => {
  const file = join(target, SKILL_FILENAME);
  if (!existsSync(file)) return { state: "missing", version: null, pristine: false };
  const content = readFileSync(file, "utf8");
  const stamp = readSkillStamp(content);
  const actual = skillHash(unstampSkill(content));
  if (actual === skillHash(shipped)) return { state: "current", version: stamp?.version ?? null, pristine: true };
  if (stamp === null) return { state: "stale", version: null, pristine: false };
  return stamp.hash === actual ? { state: "stale", version: stamp.version, pristine: true } : { state: "modified", version: stamp.version, pristine: false };
};

export interface SkillLocation {
  readonly tool: SkillTool;
  readonly scope: "project" | "global";
  /** The installed skill directory (`<skills root>/tasks`). */
  readonly path: string;
  readonly state: SkillState;
  readonly version: string | null;
  /** The command that brings this location to the running tk; null when current or missing. */
  readonly fix: string | null;
}

/** Every known install location — project and global, per tool — classified against the skill this tk ships. */
export const skillLocations = (root: string): readonly SkillLocation[] => {
  const shipped = SHIPPED_SKILL;
  const seen = new Set<string>();
  const rows: SkillLocation[] = [];
  for (const scope of ["project", "global"] as const) {
    for (const tool of SKILL_TOOL_NAMES) {
      const path = join(scope === "project" ? join(root, SKILL_TOOLS[tool].project) : join(homedir(), SKILL_TOOLS[tool].global), SKILL_SLUG);
      if (seen.has(path)) continue;
      seen.add(path);
      const found = inspectSkill(path, shipped);
      const fix = found.state === "stale" || found.state === "modified"
        ? `tk skill install${tool === "agents" ? "" : ` --tool ${tool}`} --${scope === "project" ? "local" : "global"}${found.pristine ? "" : " --force"}`
        : null;
      rows.push({ tool, scope, path, state: found.state, version: found.version, fix });
    }
  }
  return rows;
};

export interface SkillResult {
  /** Path of a file holding the shipped skill; empty only when a compiled binary could not write its extracted copy (everything but `path` reads the embedded one). */
  readonly path: string;
  /** Full SKILL.md content. */
  readonly skill: string;
  /** Human-mode default printout: content, unless `path`/`install` subcommand. */
  readonly text: string;
  /** Install only: where the skill was installed. */
  readonly target?: string;
  /** Install only: which skills root received the copy. */
  readonly scope?: "local" | "global" | undefined;
  /** Install only: what happened — `current` wrote nothing, `restamped` refreshed only the version stamp. */
  readonly action?: "installed" | "updated" | "restamped" | "current" | "kept";
  /** Install only: the running tk version, now stamped on the copy. */
  readonly version?: string;
  /** Install only: version stamped on the copy that was there before (null: none, or installed before the stamp existed). */
  readonly previous_version?: string | null;
  /** `status` only: the report, also the `--json` payload. */
  readonly status?: InstallStatus;
}

/** One interactive prompt; resolves to "" when stdin is not a TTY so agents never hang. */
const ask = async (question: string): Promise<string> => {
  if (process.stdin.isTTY !== true) return "";
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await readline.question(question)).trim(); } finally { readline.close(); }
};

/**
 * Destination scope: explicit `--global`/`--local` win; otherwise interactive
 * runs offer the choice with the project dir as the default, and
 * non-interactive runs default to the existing project dir, then the existing
 * global dir, else the project dir.
 */
const chooseScope = async (args: ParsedArgs, root: string, tool: SkillTool): Promise<"local" | "global"> => {
  const wantsGlobal = booleanFlag(args, "global");
  const wantsLocal = booleanFlag(args, "local");
  if (wantsGlobal && wantsLocal) throw new Error("skill install accepts either --global or --local, not both");
  if (wantsGlobal) return "global";
  if (wantsLocal) return "local";
  if (process.stdin.isTTY === true) {
    const answer = await ask(`Install the tasks skill to:\n  1. project (${join(root, SKILL_TOOLS[tool].project)})\n  2. global (${join(homedir(), SKILL_TOOLS[tool].global)})\nChoice [1]: `);
    if (answer === "" || answer === "1") return "local";
    if (answer === "2") return "global";
    throw new Error(`unrecognized choice: ${answer} (pick 1 or 2)`);
  }
  if (existsSync(join(root, SKILL_TOOLS[tool].project))) return "local";
  if (existsSync(join(homedir(), SKILL_TOOLS[tool].global))) return "global";
  return "local";
};

const installSkill = async (args: ParsedArgs, skillFile: string, root: string): Promise<SkillResult> => {
  // Escape hatch: `--install <dir>` installs into an arbitrary skills directory
  // (e.g. ~/.pi/agent/skills); the `install` subcommand uses the standard
  // skills.sh roots.
  const explicit = stringFlag(args, "install");
  const tool = chooseTool(args);
  const scope = explicit === undefined ? await chooseScope(args, root, tool) : undefined;
  const base = explicit !== undefined ? resolve(explicit) : scope === "global" ? join(homedir(), SKILL_TOOLS[tool].global) : join(root, SKILL_TOOLS[tool].project);
  const target = join(base, SKILL_SLUG);
  const other = scope === undefined ? undefined : scope === "local" ? "global" : "local";
  const hint = other === undefined ? "" : ` (or --${other} for the other scope)`;
  const shipped = SHIPPED_SKILL;
  const stamped = stampSkill(shipped);
  const installedFile = join(target, SKILL_FILENAME);
  const before = inspectSkill(target, shipped);
  const where = `${target} ${dim(`(${tool === "agents" ? "" : `${tool} `}${scope ?? "custom dir"})`)}`;
  // Already what this tk ships and stamped by it: nothing to write, nothing to confirm.
  if (before.state === "current" && readFileSync(installedFile, "utf8") === stamped) {
    return { path: skillFile, skill: "", target, scope, action: "current", version: VERSION, previous_version: before.version, text: `${green("✓")} tasks skill ${describeChange("current", VERSION, before.version, false)} at ${where}` };
  }
  // A copy that is provably some tk's shipped skill (or nothing at all) is
  // replaced freely; anything else may hold local edits, so it needs consent.
  if (existsSync(target) && !before.pristine) {
    if (booleanFlag(args, "force")) {
      // Replace below; --force also skips the prompt on an existing install.
    } else if (process.stdin.isTTY === true) {
      const answer = await ask(`tasks already exists at ${target}${before.state === "modified" ? " and was edited by hand" : ""}\nOverwrite? [y/N] `);
      if (answer !== "y" && answer !== "yes") {
        return { path: skillFile, skill: "", action: "kept", text: `kept existing install at ${target} (re-run with --force to replace${hint})` };
      }
    } else {
      throw new Error(`tasks already exists at ${target}${before.state === "modified" ? " and was edited by hand" : before.state === "stale" ? " (installed before tk stamped skills, so local edits cannot be ruled out)" : ""}; re-run with --force to replace it${hint}`);
    }
  }
  // The skill directory is the one file; it is written from the embedded copy, never copied from disk.
  await rm(target, { force: true, recursive: true });
  await mkdir(target, { recursive: true });
  await writeFile(installedFile, stamped);
  const action = before.state === "missing" ? "installed" : before.state === "current" ? "restamped" : "updated";
  return {
    path: skillFile,
    skill: "",
    target,
    scope,
    action,
    version: VERSION,
    previous_version: before.version,
    text: `${green("✓")} tasks skill ${describeChange(action, VERSION, before.version, before.state === "modified")} at ${where}`,
  };
};

export interface InstallRow {
  readonly kind: "skill" | "block";
  /** Skill rows: the agent whose skills root this is. Block rows: null. */
  readonly tool: SkillTool | null;
  readonly scope: "project" | "global";
  /** Skill rows: the installed skill directory. Block rows: the instruction file. */
  readonly path: string;
  readonly state: SkillState;
  /** tk version that wrote the install; null when missing or written before the stamp existed. */
  readonly version: string | null;
  /** The command that fixes a stale or modified install; null otherwise. */
  readonly fix: string | null;
  readonly note?: string;
}

export interface InstallStatus {
  /** The running tk version — what an install would stamp. */
  readonly tk_version: string;
  /** True when nothing installed is stale. */
  readonly ok: boolean;
  readonly counts: Readonly<Record<SkillState, number>>;
  readonly installs: readonly InstallRow[];
}

/**
 * Every place tk writes agent guidance — the skill per tool and scope, and
 * the managed block per instruction file at the project root — classified
 * against what the running tk ships. A file with no tk block reads as
 * `missing`; malformed markers read as `modified` with a note.
 */
export const collectInstallStatus = async (root: string): Promise<InstallStatus> => {
  const installs: InstallRow[] = skillLocations(root).map((row) => ({ kind: "skill", ...row }));
  for (const { file, flag } of BLOCK_TARGETS) {
    const block = await inspectBlockFile(join(root, file));
    const absent = block.state === "missing" || block.state === "no-section";
    const malformed = block.state === "malformed";
    const state: SkillState = absent ? "missing" : malformed ? "modified" : block.state as SkillState;
    installs.push({
      kind: "block", tool: null, scope: "project", path: block.file, state, version: block.version,
      fix: state === "stale" || (state === "modified" && !malformed) ? `tk onboard install${flag}` : null,
      ...(malformed ? { note: "malformed markers — repair by hand" } : {}),
    });
  }
  const counts = { current: 0, stale: 0, modified: 0, missing: 0 };
  for (const row of installs) counts[row.state] += 1;
  return { tk_version: VERSION, ok: counts.stale === 0, counts, installs };
};

const rowName = (row: InstallRow): string => row.kind === "skill" ? `${row.tool} ${row.scope} skill` : `${basename(row.path)} block`;

/** `tk skill status`: one row per known location — state, writing version, path — with the fix command under each row that needs one. */
export const formatInstallStatus = (status: InstallStatus): string => {
  const lines: string[] = [`tk ${status.tk_version} — installed agent guidance`];
  for (const kind of ["skill", "block"] as const) {
    lines.push("", kind === "skill" ? "Skill (tk skill install)" : "Instruction-file block (tk onboard install)");
    for (const row of status.installs.filter((entry) => entry.kind === kind)) {
      const label = (kind === "skill" ? `${row.tool} ${row.scope}` : basename(row.path)).padEnd(15);
      const version = row.state === "missing" ? "-" : row.version ?? "unstamped";
      const detail = row.state === "stale" ? `${version} → ${status.tk_version}` : version;
      const icon = row.state === "current" ? green("✓") : row.state === "stale" ? yellow("⚠") : row.state === "modified" ? red("✎") : dim("·");
      const line = `  ${icon} ${label} ${row.state.padEnd(8)} ${detail.padEnd(18)} ${row.path}`;
      lines.push(row.state === "missing" ? dim(line) : line);
      if (row.fix !== null) lines.push(`      fix: ${row.fix}${row.state === "modified" ? dim("  (replaces local edits)") : ""}`);
      if (row.note !== undefined) lines.push(`      ${row.note}`);
    }
  }
  const { current, stale, modified } = status.counts;
  lines.push("", stale === 0 && modified === 0 ? `${green("✓")} ${current} installed, all current with tk ${status.tk_version}` : `${stale > 0 ? yellow("⚠") : green("✓")} ${current} current, ${stale} stale, ${modified} modified`);
  return lines.join("\n");
};

/** `tk doctor` row: counts, plus where to look when something is not current. */
export const installSummary = (status: InstallStatus): string => {
  const { current, stale, modified } = status.counts;
  if (current + stale + modified === 0) return dim("none installed (tk skill install · tk onboard install)");
  const parts = [`${current} current`, ...(stale > 0 ? [`${stale} stale`] : []), ...(modified > 0 ? [`${modified} modified`] : [])].join(", ");
  return stale === 0 && modified === 0 ? `${green("✓")} ${parts} (tk ${status.tk_version})` : `${stale > 0 ? yellow("⚠") : green("✓")} ${parts} — run: tk skill status`;
};

/** `tk prime` warning: one line, only when an install is stale, naming the fix. Null when there is nothing to say. */
export const installWarning = (status: InstallStatus): string | null => {
  const stale = status.installs.filter((row) => row.state === "stale");
  if (stale.length === 0) return null;
  const first = stale[0]!;
  if (stale.length === 1) return `⚠ ${rowName(first)} is stale (${first.version ?? "unstamped"} → ${status.tk_version}) — run: ${first.fix}`;
  const fixes = stale.length <= 3 ? stale.map((row) => row.fix).join(" && ") : "tk skill status";
  return `⚠ ${stale.length} tk installs are stale (${[...new Set(stale.map((row) => row.version ?? "unstamped"))].join(", ")} → ${status.tk_version}): ${stale.map(rowName).join(", ")} — run: ${fixes}`;
};

/**
 * Install status for surfaces that must never fail on it (doctor, prime):
 * null when it cannot be collected. `_moduleDir` is unused — the shipped
 * skill and template are embedded (assets.ts) — and kept for the callers.
 */
export const tryInstallStatus = async (_moduleDir: string, root: string): Promise<InstallStatus | null> => collectInstallStatus(root).catch(() => null);

export const runSkill = async (args: ParsedArgs, moduleDir: string, root: string | null): Promise<SkillResult> => {
  const sub = args.positionals[1];
  if (sub === "path") { const skillPath = locateSkillFile(moduleDir); return { path: skillPath, skill: "", text: skillPath }; }
  // Only `path` needs the file on disk; the rest read the embedded copy, so an unwritable cache dir must not fail them.
  let skillPath = "";
  try { skillPath = locateSkillFile(moduleDir); } catch { /* reported as an empty path */ }
  if (sub === "install" || stringFlag(args, "install") !== undefined) return installSkill(args, skillPath, root ?? process.cwd());
  if (sub === "status") {
    const status = await collectInstallStatus(root ?? process.cwd());
    return { path: skillPath, skill: "", status, text: formatInstallStatus(status) };
  }
  return { path: skillPath, skill: SHIPPED_SKILL, text: SHIPPED_SKILL };
};
