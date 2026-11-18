/**
 * `tk onboard` — managed onboarding block for agent instruction files.
 *
 * Ported from beads (cmd/bd/setup/agents.go, internal/templates/agents/render.go,
 * cmd/bd/setup/utils.go) with the same contracts, tk names:
 *
 * - The managed section is the span between a `<!-- BEGIN TK INTEGRATION` and
 *   `<!-- END TK INTEGRATION -->` marker. Only that span is tk-owned: user
 *   content outside it survives install, update, and removal byte-for-byte,
 *   with no whitespace normalization — replacement consumes exactly one
 *   trailing newline after the END marker.
 * - The rendered begin marker is stamped with the tk app version that wrote
 *   it and a content hash:
 *   `<!-- BEGIN TK INTEGRATION v:<tk version> hash:<8 hex> -->` where the
 *   hash is the first 8 hex chars of the sha256 of the body. Staleness is a
 *   content question, never a version one: the body actually in the file is
 *   hashed and compared with the shipped body — equal is `current` whatever
 *   the stamp says (install then only refreshes the stamp); different with a
 *   marker hash that still matches the file's body is `stale` (an older tk
 *   wrote it); different with a marker hash that does not is `modified`
 *   (edited by hand). Markers written before the version stamp
 *   (`v:1 hash:<8 hex>`, a constant counter) and legacy unversioned markers
 *   (`<!-- BEGIN TK INTEGRATION -->`) parse with a null version and still
 *   splice correctly; older tk reads the new marker too (it ignores a
 *   non-integer `v:` and compares the hash).
 * - The section body ships as a data file (templates/agents/tk-section.md)
 *   carrying the legacy markers, stripped at render time — the same file
 *   convention as beads' defaults/beads-section.md, including the CRLF
 *   normalization that prevents doubled markers on Windows checkouts
 *   (beads #3552).
 * - Writes are atomic (temp file in the target directory + rename) and refuse
 *   to write through a symlink (utils.go atomicWriteFile).
 */
import { access, lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { stringFlag, type ParsedArgs } from "./args.js";
import { output, VERSION } from "./presentation.js";

const beginPrefix = "<!-- BEGIN TK INTEGRATION";
const legacyBeginMarker = "<!-- BEGIN TK INTEGRATION -->";
const endMarker = "<!-- END TK INTEGRATION -->";

/** Instruction files per tool, mirroring beads' per-tool integrations (claude.go → CLAUDE.md, gemini.go → GEMINI.md, the rest → AGENTS.md). */
const TOOL_FILES: Readonly<Record<string, string>> = {
  agents: "AGENTS.md",
  claude: "CLAUDE.md",
  gemini: "GEMINI.md",
  codex: "AGENTS.md",
  cursor: "AGENTS.md",
  pi: "AGENTS.md",
};
const TOOL_NAMES = Object.keys(TOOL_FILES).join(", ");

/** Template lookup: src → ../templates/agents/, built tree one level deeper (mirrors skill.ts skillCandidates). */
const templateCandidates = (moduleDir: string): readonly string[] => [
  resolve(moduleDir, "../templates/agents/tk-section.md"),
  resolve(moduleDir, "../../templates/agents/tk-section.md"),
];

const findTemplate = async (moduleDir: string): Promise<string> => {
  for (const candidate of templateCandidates(moduleDir)) {
    if (await access(candidate).then(() => true, () => false)) return candidate;
  }
  throw new Error(`tk-section.md template not found (looked in ${templateCandidates(moduleDir).join(", ")})`);
};

/**
 * Body of the managed section from the data file: CRLF normalized, trailing
 * newlines trimmed, legacy begin/end markers stripped (render.go
 * templateBodyWithOpts; the marker-in-file convention keeps the file readable
 * standalone and lets render strip Windows CRLFs before the hash).
 */
const templateBody = async (moduleDir: string): Promise<string> => {
  const raw = await readFile(await findTemplate(moduleDir), "utf8");
  const body = raw.replace(/\r\n/g, "\n").trimEnd();
  if (body.startsWith(legacyBeginMarker + "\n") && body.endsWith("\n" + endMarker)) {
    return body.slice(legacyBeginMarker.length + 1, -(endMarker.length + 1));
  }
  return body;
};

/** First 8 hex chars of the sha256 of the body (render.go computeHash). */
export const computeHash = (body: string): string => createHash("sha256").update(body).digest("hex").slice(0, 8);

/** The managed section wrapped in markers stamped with the writing tk version and the body hash (render.go RenderSection). */
export const renderSection = (body: string, version: string = VERSION): string =>
  `<!-- BEGIN TK INTEGRATION v:${version} hash:${computeHash(body)} -->\n${body}\n${endMarker}\n`;

export interface SectionMeta {
  /** tk app version that wrote the block; null for pre-stamp markers (`v:1`, a constant counter) and the unversioned legacy marker. */
  readonly version: string | null;
  readonly hash: string;
}

/** A tk app version (`0.7.1`, `1.0.0-rc.1`) — as opposed to the bare integer counter older markers carried. */
const TK_VERSION = /^\d+\.\d+(\.\d+)?([-+][0-9A-Za-z.+-]+)?$/;

/** Parses a BEGIN marker line; the legacy unversioned marker parses as {version: null, hash: ""} (render.go ParseMarker). */
export const parseMarker = (line: string): SectionMeta | null => {
  const trimmed = line.trim();
  if (!trimmed.startsWith(beginPrefix)) return null;
  const inner = trimmed
    .slice(beginPrefix.length)
    .trimEnd()
    .replace(/-->$/, "")
    .trim();
  if (inner === "") return { version: null, hash: "" };
  const meta: { version: string | null; hash: string } = { version: null, hash: "" };
  for (const part of inner.split(/\s+/)) {
    const cut = part.indexOf(":");
    if (cut === -1) continue;
    const key = part.slice(0, cut);
    const value = part.slice(cut + 1);
    if (key === "v" && TK_VERSION.test(value)) meta.version = value;
    else if (key === "hash") meta.hash = value;
  }
  return meta;
};

export type SectionState = "current" | "stale" | "modified";

export type SectionInspection =
  | { readonly outcome: "no-section" }
  | { readonly outcome: "malformed"; readonly message: string }
  | {
    readonly outcome: "section";
    /** current = body equals the shipped body; stale = an older tk's body, untouched; modified = body edited since it was written. */
    readonly state: SectionState;
    readonly meta: SectionMeta;
    /** The BEGIN marker line as it stands in the file. */
    readonly markerLine: string;
    readonly begin: number;
    /** Offset just past the END marker and the one trailing newline it owns. */
    readonly end: number;
  };

/**
 * Locates the managed section and classifies it against the shipped body
 * hash. No BEGIN → "no-section"; END missing or before BEGIN → "malformed"
 * with the offending offsets. The state comes from the body actually in the
 * file (CRLF-normalized), not from the stamp.
 */
export const inspectSection = (content: string, shippedHash: string): SectionInspection => {
  const beginIdx = content.indexOf(beginPrefix);
  if (beginIdx === -1) return { outcome: "no-section" };
  const endIdx = content.indexOf(endMarker);
  if (endIdx === -1) {
    return { outcome: "malformed", message: `BEGIN marker at offset ${beginIdx} but no END marker` };
  }
  if (endIdx < beginIdx) {
    return { outcome: "malformed", message: `END marker at offset ${endIdx} before BEGIN at ${beginIdx}` };
  }
  const firstLineEnd = content.indexOf("\n", beginIdx);
  const markerLine = (firstLineEnd === -1 || firstLineEnd > endIdx ? content.slice(beginIdx, endIdx) : content.slice(beginIdx, firstLineEnd)).replace(/\r$/, "");
  const meta = parseMarker(markerLine) ?? { version: null, hash: "" };
  const rawBody = firstLineEnd === -1 || firstLineEnd > endIdx ? "" : content.slice(firstLineEnd + 1, endIdx);
  const bodyHash = computeHash(rawBody.replace(/\r\n/g, "\n").replace(/\n$/, ""));
  const state: SectionState = bodyHash === shippedHash ? "current" : meta.hash === "" || meta.hash === bodyHash ? "stale" : "modified";
  let end = endIdx + endMarker.length;
  if (content[end] === "\n") end += 1;
  return { outcome: "section", state, meta, markerLine, begin: beginIdx, end };
};

export type ReplaceResult =
  | { readonly outcome: "no-section" }
  | { readonly outcome: "malformed"; readonly message: string }
  | { readonly outcome: "current"; readonly content: string }
  | { readonly outcome: "replaced"; readonly content: string };

/**
 * Splices a freshly rendered section over an existing one. No BEGIN →
 * "no-section" (caller appends); malformed markers → "malformed"; a section
 * that is already byte-for-byte the rendered one → unchanged content;
 * otherwise the section span is replaced, consuming exactly one trailing
 * newline after the END marker and leaving all surrounding bytes untouched
 * (render.go ReplaceSectionWithOpts).
 */
export const replaceSection = (content: string, currentHash: string, rendered: string): ReplaceResult => {
  const found = inspectSection(content, currentHash);
  if (found.outcome !== "section") return found;
  if (content.slice(found.begin, found.end) === rendered) return { outcome: "current", content };
  return { outcome: "replaced", content: content.slice(0, found.begin) + rendered + content.slice(found.end) };
};

/** Removes the managed section (BEGIN prefix through END marker plus one trailing newline); surrounding content untouched. */
export const removeSection = (content: string): readonly [string, boolean] => {
  const beginIdx = content.indexOf(beginPrefix);
  if (beginIdx === -1) return [content, false];
  const endIdx = content.indexOf(endMarker, beginIdx);
  if (endIdx === -1) return [content, false];
  let endOfEndMarker = endIdx + endMarker.length;
  if (content[endOfEndMarker] === "\n") endOfEndMarker += 1;
  return [content.slice(0, beginIdx) + content.slice(endOfEndMarker), true];
};

/** Atomic write: temp file in the target directory + rename (utils.go atomicWriteFile). */
const atomicWrite = async (file: string, data: string): Promise<void> => {
  const tmp = join(dirname(file), `.tk-onboard-${process.pid}-${Date.now()}.tmp`);
  await writeFile(tmp, data, { mode: 0o644 });
  await rename(tmp, file);
};

/** Target file: `--file <path>` wins (any path); else `--tool <name>` (per-tool file mapping); else AGENTS.md. */
const targetFile = (args: ParsedArgs, start: string): string => {
  const explicit = stringFlag(args, "file");
  if (explicit !== undefined) return isAbsolute(explicit) ? explicit : resolve(start, explicit);
  const tool = stringFlag(args, "tool");
  if (tool !== undefined) {
    const name = TOOL_FILES[tool];
    if (name === undefined) throw new Error(`unknown --tool: ${tool} (expected ${TOOL_NAMES})`);
    return join(start, name);
  }
  return join(start, "AGENTS.md");
};

const readOptional = async (file: string): Promise<string | null> => readFile(file, "utf8").then(
  (content) => content,
  () => null,
);

/** `current` = nothing written; `restamped` = same body, only the version stamp refreshed. */
export type InstallAction = "created" | "added" | "updated" | "restamped" | "current" | "skipped-symlink";

export interface InstallResult {
  readonly file: string;
  readonly action: InstallAction;
  /** tk version now stamped on the block (the running tk). */
  readonly version: string;
  /** Version stamped on the block that was there before; null when there was none or it predates the stamp. */
  readonly previous_version: string | null;
  /** State of the block that was there before; null when there was none. */
  readonly previous_state: SectionState | null;
}

const installOnboard = async (args: ParsedArgs, start: string, moduleDir: string): Promise<InstallResult> => {
  const file = targetFile(args, start);
  const info = await lstat(file).catch(() => null);
  if (info !== null && info.isSymbolicLink()) {
    // utils.go atomicWriteFile refuses symlink writes; warn and leave the file alone.
    return { file, action: "skipped-symlink", version: VERSION, previous_version: null, previous_state: null };
  }
  const body = await templateBody(moduleDir);
  const currentHash = computeHash(body);
  const rendered = renderSection(body);
  const content = await readOptional(file);
  let next: string;
  let action: InstallAction;
  let previousVersion: string | null = null;
  let previousState: SectionState | null = null;
  if (content === null || content === "") {
    // New-file scaffold, adapted from beads createNewAgentsFileWithOpts.
    next = `# Project Instructions for AI Agents

This file provides instructions and context for AI coding agents working on this project.

${rendered}
## Build & Test

_Add your build and test commands here_

\`\`\`bash
# Example:
# npm install
# npm test
\`\`\`

## Architecture Overview

_Add a brief overview of your project architecture_

## Conventions & Patterns

_Add your project-specific conventions here_
`;
    action = "created";
  } else {
    const found = inspectSection(content, currentHash);
    if (found.outcome === "malformed") throw new Error(`malformed TK markers in ${basename(file)}: ${found.message}`);
    if (found.outcome === "no-section") {
      // beads appends with a blank-line join; the rendered section already ends in "\n".
      next = `${content}\n\n${rendered}`;
      action = "added";
    } else {
      previousVersion = found.meta.version;
      previousState = found.state;
      next = content.slice(0, found.begin) + rendered + content.slice(found.end);
      // Same bytes → nothing to write; same body under another stamp → a quiet restamp, not an update.
      action = next === content ? "current" : found.state === "current" ? "restamped" : "updated";
    }
  }
  if (action !== "current") {
    await mkdir(dirname(file), { recursive: true });
    await atomicWrite(file, next);
  }
  return { file, action, version: VERSION, previous_version: previousVersion, previous_state: previousState };
};

export type CheckState = "missing" | "no-section" | "malformed" | "stale" | "modified" | "current";

export interface BlockStatus {
  readonly file: string;
  readonly state: CheckState;
  /** tk version stamped on the installed block; null when absent or written before the stamp existed. */
  readonly version: string | null;
  /** The running tk version — what an install would stamp. */
  readonly current_version: string;
}

/** State of the managed block in one instruction file, against the body this tk ships. */
export const inspectBlockFile = async (file: string, moduleDir: string): Promise<BlockStatus> => {
  const content = await readOptional(file);
  if (content === null) return { file, state: "missing", version: null, current_version: VERSION };
  const found = inspectSection(content, computeHash(await templateBody(moduleDir)));
  if (found.outcome !== "section") return { file, state: found.outcome, version: null, current_version: VERSION };
  return { file, state: found.state, version: found.meta.version, current_version: VERSION };
};

/** Instruction files `tk onboard` knows, one row per distinct file, with the `--tool` flag that targets it. */
export const BLOCK_TARGETS: readonly { readonly file: string; readonly flag: string }[] = [
  { file: "AGENTS.md", flag: "" },
  { file: "CLAUDE.md", flag: " --tool claude" },
  { file: "GEMINI.md", flag: " --tool gemini" },
];

const checkOnboard = async (args: ParsedArgs, start: string, moduleDir: string): Promise<BlockStatus> => {
  const result = await inspectBlockFile(targetFile(args, start), moduleDir);
  if (result.state !== "current") process.exitCode = 1;
  return result;
};

const removeOnboard = async (args: ParsedArgs, start: string): Promise<{ file: string; removed: boolean }> => {
  const file = targetFile(args, start);
  const content = await readOptional(file);
  if (content === null) return { file, removed: false };
  const [next, removed] = removeSection(content);
  if (!removed) return { file, removed: false };
  await atomicWrite(file, next);
  return { file, removed: true };
};

/** `updated 0.7.0 → 0.7.1`, `installed 0.7.1`, or `already current (0.7.1)` — the wording shared with `tk skill install`. */
export const describeChange = (action: "installed" | "updated" | "restamped" | "current", version: string, previous: string | null, edited: boolean): string => {
  if (action === "installed") return `installed ${version}`;
  if (action === "current") return `already current (${version})`;
  if (action === "restamped") return `already current (${version}; stamp refreshed from ${previous ?? "unstamped"})`;
  if (previous === version) return `updated (${version}; ${edited ? "local edits replaced" : "content refreshed"})`;
  return `updated ${previous ?? "unstamped"} → ${version}${edited ? " (local edits replaced)" : ""}`;
};

export const describeInstall = ({ file, action, version, previous_version, previous_state }: InstallResult): string => {
  const agentsFile = basename(file);
  if (action === "created") return `✓ Created ${agentsFile} with the tk section — ${describeChange("installed", version, null, false)}`;
  if (action === "added") return `✓ Added the tk section to ${agentsFile} — ${describeChange("installed", version, null, false)}`;
  if (action === "skipped-symlink") return `⚠ ${file} is a symlink — refusing to write through it (remove the link or pass --file)`;
  return `✓ tk section in ${agentsFile} ${describeChange(action, version, previous_version, previous_state === "modified")}`;
};

const versionLabel = (version: string | null): string => version ?? "unstamped";

const describeCheck = ({ file, state, version, current_version }: BlockStatus): string => {
  const agentsFile = basename(file);
  if (state === "missing") return `✗ ${agentsFile} not found\n  Run: tk onboard install (to create)`;
  if (state === "no-section") return `⚠ ${agentsFile} exists but no tk section found\n  Run: tk onboard install (to add the section)`;
  if (state === "malformed") return `✗ ${agentsFile} has malformed tk markers (BEGIN without a matching END)\n  Fix the markers by hand, then run: tk onboard install`;
  if (state === "stale") return `⚠ tk section installed but stale (${versionLabel(version)} → ${current_version}): ${file}\n  Run: tk onboard install (to update)`;
  if (state === "modified") return `⚠ tk section edited by hand (written by ${versionLabel(version)}; running ${current_version}): ${file}\n  Run: tk onboard install (replaces the edits with the shipped section)`;
  return `✓ tk section installed: ${file} (current, ${version === null ? `unstamped; tk ${current_version}` : version === current_version ? version : `written by ${version}; tk ${current_version}`})`;
};

const describeRemove = ({ file, removed }: { file: string; removed: boolean }): string => {
  if (removed) return `✓ Removed tk section from ${basename(file)}`;
  return `No tk section found in ${basename(file)}`;
};

/**
 * `tk onboard [install|check|remove]` — bare prints the section body.
 * `check` mirrors beads: missing/no-section/stale exit 1, current exits 0
 * (set via process.exitCode so JSON output still flows).
 */
export const runOnboard = async (args: ParsedArgs, start: string, json: boolean, moduleDir: string): Promise<void> => {
  const sub = args.positionals[1];
  if (sub === "install") {
    const result = await installOnboard(args, start, moduleDir);
    if (json) output(result, true);
    else console.log(describeInstall(result));
    return;
  }
  if (sub === "check") {
    const result = await checkOnboard(args, start, moduleDir);
    if (json) output(result, true);
    else console.log(describeCheck(result));
    return;
  }
  if (sub === "remove") {
    const result = await removeOnboard(args, start);
    if (json) output(result, true);
    else console.log(describeRemove(result));
    return;
  }
  if (sub !== undefined) throw new Error(`unknown onboard subcommand: ${sub} (expected install, check, remove)`);
  const body = await templateBody(moduleDir);
  if (json) output({ text: body }, true);
  else process.stdout.write(`${body}\n`);
};
