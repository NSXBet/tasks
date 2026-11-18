/**
 * Version stamp on installed agent guidance (tasks-16f5): the installed
 * SKILL.md and the AGENTS.md managed block say which tk app version wrote
 * them, staleness is a content question, and `tk skill status` / `tk doctor`
 * / `tk prime` report an install that differs from the running tk together
 * with the command that fixes it.
 */
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectSection, parseMarker, renderSection } from "../src/onboard.js";
import { VERSION } from "../src/presentation.js";
import { inspectSkill, readSkillStamp, skillHash, stampSkill, unstampSkill } from "../src/skill.js";

const executable = join(import.meta.dir, "../../cli/src/tk.ts");
const shippedSkill = readFileSync(join(import.meta.dir, "../skills/tasks/SKILL.md"), "utf8");
const dirs: string[] = [];
function temp(): string { const value = mkdtempSync(join(tmpdir(), "tk-install-version-")); dirs.push(value); return value; }
/** A project root and an isolated HOME, so global locations never touch the real one. */
function sandbox(): { readonly project: string; readonly home: string } { const base = temp(); const project = join(base, "project"); const home = join(base, "home"); mkdirSync(project); mkdirSync(home); return { project, home }; }
function run(directory: string, home: string, args: readonly string[]): { readonly stdout: string; readonly stderr: string; readonly status: number } {
  const result = Bun.spawnSync([process.execPath, executable, "-C", directory, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, HOME: home, NO_COLOR: "1" } });
  return { stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr), status: result.exitCode };
}
function json<T>(directory: string, home: string, args: readonly string[]): T { const result = run(directory, home, [...args, "--json"]); expect(result.status, result.stderr).toBe(0); return JSON.parse(result.stdout) as T; }
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const hash8 = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 8);
/** What an older tk would have installed: its own (different) shipped skill, stamped by it. */
const olderSkill = (version: string): string => stampSkill(shippedSkill.replace("# Tasks\n", "# Tasks\n\nGuidance an older tk shipped.\n"), version);

interface Row { readonly kind: string; readonly tool: string | null; readonly scope: string; readonly path: string; readonly state: string; readonly version: string | null; readonly fix: string | null }
interface Status { readonly tk_version: string; readonly ok: boolean; readonly counts: Record<string, number>; readonly installs: readonly Row[] }
const find = (status: Status, kind: string, tool: string | null, scope: string, file?: string): Row => status.installs.find((row) => row.kind === kind && row.tool === tool && row.scope === scope && (file === undefined || row.path.endsWith(file)))!;

describe("skill stamp (frontmatter metadata.tk-version / tk-hash)", () => {
  it("round-trips: stamp → read → unstamp restores the shipped bytes", () => {
    const stamped = stampSkill(shippedSkill, "1.2.3");
    expect(stamped).not.toBe(shippedSkill);
    expect(readSkillStamp(stamped)).toEqual({ version: "1.2.3", hash: skillHash(shippedSkill) });
    expect(skillHash(shippedSkill)).toBe(hash8(shippedSkill));
    expect(unstampSkill(stamped)).toBe(shippedSkill);
    expect(readSkillStamp(shippedSkill)).toBeNull();
    expect(unstampSkill(shippedSkill)).toBe(shippedSkill);
  });

  it("keeps the frontmatter a flat-keyed YAML block: name and description untouched, stamp inside the closing ---", () => {
    const stamped = stampSkill(shippedSkill, "1.2.3");
    const front = stamped.slice(0, stamped.indexOf("\n---\n", 4)).split("\n");
    expect(front[0]).toBe("---");
    expect(front[1]).toBe("name: tasks");
    expect(front[2]!.startsWith("description: ")).toBe(true);
    expect(front.slice(3)).toEqual(["metadata:", '  tk-version: "1.2.3"', `  tk-hash: "${skillHash(shippedSkill)}"`]);
    // Everything after the frontmatter is the shipped body, byte for byte.
    expect(stamped.slice(stamped.indexOf("\n---\n", 4))).toBe(shippedSkill.slice(shippedSkill.indexOf("\n---\n", 4)));
  });

  it("stamps under an existing metadata map and removes only its own keys", () => {
    const withMeta = "---\nname: x\nmetadata:\n  author: me\ndescription: d\n---\nbody\n";
    const stamped = stampSkill(withMeta, "1.0.0");
    expect(stamped).toBe(`---\nname: x\nmetadata:\n  tk-version: "1.0.0"\n  tk-hash: "${hash8(withMeta)}"\n  author: me\ndescription: d\n---\nbody\n`);
    expect(unstampSkill(stamped)).toBe(withMeta);
    expect(stampSkill("no frontmatter\n", "1.0.0")).toBe("no frontmatter\n");
  });

  it("classifies an installed copy: current, stale (older, untouched), modified (edited), missing", () => {
    const dir = temp();
    expect(inspectSkill(dir, shippedSkill)).toEqual({ state: "missing", version: null, pristine: false });
    const file = join(dir, "SKILL.md");
    writeFileSync(file, stampSkill(shippedSkill, "0.1.0"));
    // Same content under an older stamp is current: a version change alone never makes an install stale.
    expect(inspectSkill(dir, shippedSkill)).toEqual({ state: "current", version: "0.1.0", pristine: true });
    writeFileSync(file, shippedSkill);
    expect(inspectSkill(dir, shippedSkill)).toEqual({ state: "current", version: null, pristine: true });
    writeFileSync(file, olderSkill("0.1.0"));
    expect(inspectSkill(dir, shippedSkill)).toEqual({ state: "stale", version: "0.1.0", pristine: true });
    writeFileSync(file, `${olderSkill("0.1.0")}\nmy own note\n`);
    expect(inspectSkill(dir, shippedSkill)).toEqual({ state: "modified", version: "0.1.0", pristine: false });
    writeFileSync(file, `${stampSkill(shippedSkill, VERSION)}\nmy own note\n`);
    expect(inspectSkill(dir, shippedSkill)).toEqual({ state: "modified", version: VERSION, pristine: false });
    // No stamp and different content: an install from before stamping — stale, origin unprovable.
    writeFileSync(file, `${shippedSkill}\nolder text\n`);
    expect(inspectSkill(dir, shippedSkill)).toEqual({ state: "stale", version: null, pristine: false });
  });
});

describe("AGENTS.md block marker (v:<tk version> hash:<8 hex>)", () => {
  it("round-trips the tk version and hash through the marker", () => {
    const rendered = renderSection("body text", "1.2.3");
    const line = rendered.split("\n")[0]!;
    expect(line).toBe(`<!-- BEGIN TK INTEGRATION v:1.2.3 hash:${hash8("body text")} -->`);
    expect(parseMarker(line)).toEqual({ version: "1.2.3", hash: hash8("body text") });
    expect(parseMarker(renderSection("body text").split("\n")[0]!)).toEqual({ version: VERSION, hash: hash8("body text") });
    expect(parseMarker("<!-- BEGIN TK INTEGRATION v:1.0.0-rc.1 hash:abcd1234 -->")).toEqual({ version: "1.0.0-rc.1", hash: "abcd1234" });
  });

  it("old markers stay valid: `v:1 hash:` and the unversioned marker parse with no version, never as corrupt", () => {
    expect(parseMarker("<!-- BEGIN TK INTEGRATION v:1 hash:bab8b17b -->")).toEqual({ version: null, hash: "bab8b17b" });
    expect(parseMarker("<!-- BEGIN TK INTEGRATION -->")).toEqual({ version: null, hash: "" });
    expect(parseMarker("not a marker")).toBeNull();
    const shipped = hash8("new body");
    const oldBlock = (body: string): string => `intro\n<!-- BEGIN TK INTEGRATION v:1 hash:${hash8(body)} -->\n${body}\n<!-- END TK INTEGRATION -->\noutro\n`;
    // Written by an older tk with an older body → stale; with today's body → current (only the stamp is old).
    expect(inspectSection(oldBlock("old body"), shipped)).toMatchObject({ outcome: "section", state: "stale", meta: { version: null } });
    expect(inspectSection(oldBlock("new body"), shipped)).toMatchObject({ outcome: "section", state: "current", meta: { version: null } });
  });

  it("a tk that only knows the integer counter still reads the new marker's hash", () => {
    // The pre-stamp parser, verbatim in behaviour: `v` only when all digits, `hash` as is.
    const legacyParse = (line: string): { version: number; hash: string } => {
      const meta = { version: 0, hash: "" };
      for (const part of line.trim().slice("<!-- BEGIN TK INTEGRATION".length).replace(/-->$/, "").trim().split(/\s+/)) {
        const cut = part.indexOf(":"); if (cut === -1) continue;
        if (part.slice(0, cut) === "v" && /^\d+$/.test(part.slice(cut + 1))) meta.version = Number(part.slice(cut + 1));
        else if (part.slice(0, cut) === "hash") meta.hash = part.slice(cut + 1);
      }
      return meta;
    };
    expect(legacyParse(renderSection("body text", "1.2.3").split("\n")[0]!)).toEqual({ version: 0, hash: hash8("body text") });
  });

  it("classifies the body in the file, not the stamp: current, stale, modified, malformed", () => {
    const shipped = hash8("new body");
    const block = (marker: string, body: string): string => `<!-- BEGIN TK INTEGRATION ${marker} -->\n${body}\n<!-- END TK INTEGRATION -->\n`;
    expect(inspectSection(block(`v:0.1.0 hash:${shipped}`, "new body"), shipped)).toMatchObject({ state: "current", meta: { version: "0.1.0" } });
    expect(inspectSection(block(`v:0.1.0 hash:${shipped}`, "new body").replaceAll("\n", "\r\n"), shipped)).toMatchObject({ state: "current" });
    expect(inspectSection(block(`v:0.1.0 hash:${hash8("old body")}`, "old body"), shipped)).toMatchObject({ state: "stale", meta: { version: "0.1.0" } });
    expect(inspectSection(block(`v:0.1.0 hash:${hash8("old body")}`, "old body, edited"), shipped)).toMatchObject({ state: "modified" });
    expect(inspectSection(block(`v:${VERSION} hash:${shipped}`, "new body, edited"), shipped)).toMatchObject({ state: "modified" });
    expect(inspectSection("no markers here\n", shipped)).toEqual({ outcome: "no-section" });
    expect(inspectSection("<!-- BEGIN TK INTEGRATION v:0.1.0 hash:x -->\nbody\n", shipped)).toMatchObject({ outcome: "malformed" });
  });
});

describe("install output: installed X / updated X → Y / already current (X)", () => {
  it("tk skill install reports what it did and never rewrites a current copy", () => {
    const { project, home } = sandbox();
    const target = join(project, ".agents", "skills", "tasks", "SKILL.md");
    const first = run(project, home, ["skill", "install", "--local"]);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain(`tasks skill installed ${VERSION} at `);
    expect(readSkillStamp(readFileSync(target, "utf8"))).toEqual({ version: VERSION, hash: skillHash(shippedSkill) });
    expect(unstampSkill(readFileSync(target, "utf8"))).toBe(shippedSkill);

    const second = run(project, home, ["skill", "install", "--local"]);
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toContain(`tasks skill already current (${VERSION}) at `);
    expect(second.stdout).not.toMatch(/updated|installed/i);

    // An older tk's untouched skill updates without --force and names both versions.
    writeFileSync(target, olderSkill("0.6.0"));
    const updated = run(project, home, ["skill", "install", "--local"]);
    expect(updated.status, updated.stderr).toBe(0);
    expect(updated.stdout).toContain(`tasks skill updated 0.6.0 → ${VERSION} at `);
    expect(readFileSync(target, "utf8")).toBe(stampSkill(shippedSkill, VERSION));

    // Same content, older stamp: still current — the stamp is refreshed, not reported as an update.
    writeFileSync(target, stampSkill(shippedSkill, "0.6.0"));
    const restamped = run(project, home, ["skill", "install", "--local"]);
    expect(restamped.stdout).toContain(`tasks skill already current (${VERSION}; stamp refreshed from 0.6.0) at `);
    expect(readSkillStamp(readFileSync(target, "utf8"))!.version).toBe(VERSION);

    // An unstamped copy with other content cannot be proven untouched: --force, then `unstamped → X`.
    writeFileSync(target, `${shippedSkill}\nolder text\n`);
    const refused = run(project, home, ["skill", "install", "--local"]);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("--force");
    expect(run(project, home, ["skill", "install", "--local", "--force"]).stdout).toContain(`tasks skill updated unstamped → ${VERSION} at `);

    // Hand edits are replaced only with --force, and the line says so.
    writeFileSync(target, `${olderSkill("0.6.0")}\nmy note\n`);
    expect(run(project, home, ["skill", "install", "--local"]).status).not.toBe(0);
    expect(run(project, home, ["skill", "install", "--local", "--force"]).stdout).toContain(`tasks skill updated 0.6.0 → ${VERSION} (local edits replaced) at `);

    const wire = json<{ action: string; version: string; previous_version: string | null; target: string }>(project, home, ["skill", "install", "--local"]);
    expect(wire).toMatchObject({ action: "current", version: VERSION, previous_version: VERSION, target: join(project, ".agents", "skills", "tasks") });
  });

  it("tk onboard install reports what it did and leaves a current file untouched (tasks-0mzr)", () => {
    const { project, home } = sandbox();
    const file = join(project, "AGENTS.md");
    expect(run(project, home, ["onboard", "install"]).stdout.trim()).toBe(`✓ Created AGENTS.md with the tk section — installed ${VERSION}`);
    const installed = readFileSync(file, "utf8");
    const second = run(project, home, ["onboard", "install"]);
    expect(second.stdout.trim()).toBe(`✓ tk section in AGENTS.md already current (${VERSION})`);
    expect(second.stdout).not.toMatch(/updated/i);
    expect(readFileSync(file, "utf8")).toBe(installed);

    // The block as an older tk wrote it: `v:1`, older body.
    const begin = installed.indexOf("<!-- BEGIN TK INTEGRATION");
    const end = installed.indexOf("<!-- END TK INTEGRATION -->");
    const around = (marker: string, body: string): string => `${installed.slice(0, begin)}<!-- BEGIN TK INTEGRATION ${marker} -->\n${body}\n${installed.slice(end)}`;
    writeFileSync(file, around(`v:1 hash:${hash8("older guidance")}`, "older guidance"));
    expect(run(project, home, ["onboard", "install"]).stdout.trim()).toBe(`✓ tk section in AGENTS.md updated unstamped → ${VERSION}`);
    expect(readFileSync(file, "utf8")).toBe(installed);

    writeFileSync(file, around(`v:0.6.0 hash:${hash8("older guidance")}`, "older guidance"));
    expect(run(project, home, ["onboard", "install"]).stdout.trim()).toBe(`✓ tk section in AGENTS.md updated 0.6.0 → ${VERSION}`);

    // Same body, old `v:1` stamp: current; the install only refreshes the stamp.
    writeFileSync(file, installed.replace(`v:${VERSION} hash:`, "v:1 hash:"));
    expect(json<{ state: string; version: string | null }>(project, home, ["onboard", "check"])).toMatchObject({ state: "current", version: null });
    expect(run(project, home, ["onboard", "install"]).stdout.trim()).toBe(`✓ tk section in AGENTS.md already current (${VERSION}; stamp refreshed from unstamped)`);
    expect(readFileSync(file, "utf8")).toBe(installed);

    // A hand-edited block is `modified`; install puts the shipped section back and says so.
    writeFileSync(file, installed.replace("<!-- END TK INTEGRATION -->", "my own rule\n<!-- END TK INTEGRATION -->"));
    const check = run(project, home, ["onboard", "check", "--json"]);
    expect(check.status).not.toBe(0);
    expect(JSON.parse(check.stdout)).toMatchObject({ state: "modified", version: VERSION, current_version: VERSION });
    expect(run(project, home, ["onboard", "install"]).stdout.trim()).toBe(`✓ tk section in AGENTS.md updated (${VERSION}; local edits replaced)`);
    expect(json<{ action: string; version: string; previous_version: string | null }>(project, home, ["onboard", "install"])).toMatchObject({ action: "current", version: VERSION, previous_version: VERSION });
  });
});

describe("staleness surfaces: tk skill status, tk doctor, tk prime", () => {
  it("tk skill status lists every known location with state, version, and the fix command", () => {
    const { project, home } = sandbox();
    const empty = json<Status>(project, home, ["skill", "status"]);
    expect(empty.tk_version).toBe(VERSION);
    expect(empty.ok).toBe(true);
    // 5 tools × project/global, plus AGENTS.md, CLAUDE.md, GEMINI.md.
    expect(empty.installs).toHaveLength(13);
    expect(empty.installs.every((row) => row.state === "missing" && row.fix === null && row.version === null)).toBe(true);
    expect(find(empty, "skill", "omp", "global").path).toBe(join(home, ".omp", "agent", "skills", "tasks"));
    expect(find(empty, "skill", "claude", "project").path).toBe(join(project, ".claude", "skills", "tasks"));

    run(project, home, ["skill", "install", "--local"]);
    run(project, home, ["onboard", "install"]);
    mkdirSync(join(home, ".claude", "skills", "tasks"), { recursive: true });
    writeFileSync(join(home, ".claude", "skills", "tasks", "SKILL.md"), olderSkill("0.6.0"));
    mkdirSync(join(project, ".codex", "skills", "tasks"), { recursive: true });
    writeFileSync(join(project, ".codex", "skills", "tasks", "SKILL.md"), `${stampSkill(shippedSkill, VERSION)}\nmy note\n`);
    mkdirSync(join(home, ".pi", "agent", "skills", "tasks"), { recursive: true });
    writeFileSync(join(home, ".pi", "agent", "skills", "tasks", "SKILL.md"), `${shippedSkill}\nolder text\n`);
    writeFileSync(join(project, "CLAUDE.md"), `<!-- BEGIN TK INTEGRATION v:1 hash:${hash8("older guidance")} -->\nolder guidance\n<!-- END TK INTEGRATION -->\n`);

    const status = json<Status>(project, home, ["skill", "status"]);
    expect(status.ok).toBe(false);
    expect(status.counts).toEqual({ current: 2, stale: 3, modified: 1, missing: 7 });
    expect(find(status, "skill", "agents", "project")).toMatchObject({ state: "current", version: VERSION, fix: null });
    expect(find(status, "skill", "claude", "global")).toMatchObject({ state: "stale", version: "0.6.0", fix: "tk skill install --tool claude --global" });
    expect(find(status, "skill", "codex", "project")).toMatchObject({ state: "modified", version: VERSION, fix: "tk skill install --tool codex --local --force" });
    expect(find(status, "skill", "pi", "global")).toMatchObject({ state: "stale", version: null, fix: "tk skill install --tool pi --global --force" });
    expect(find(status, "block", null, "project", "AGENTS.md")).toMatchObject({ state: "current", version: VERSION, fix: null });
    expect(find(status, "block", null, "project", "CLAUDE.md")).toMatchObject({ state: "stale", version: null, fix: "tk onboard install --tool claude" });

    const human = run(project, home, ["skill", "status"]).stdout;
    expect(human).toContain(`tk ${VERSION} — installed agent guidance`);
    expect(human).toMatch(new RegExp(`claude global +stale +0\\.6\\.0 → ${VERSION.replaceAll(".", "\\.")}`));
    expect(human).toContain("fix: tk skill install --tool claude --global\n");
    expect(human).toContain("fix: tk skill install --tool codex --local --force");
    expect(human).toMatch(/CLAUDE\.md +stale +unstamped → /);
    expect(human).toContain("fix: tk onboard install --tool claude");
    expect(human).toContain("2 current, 3 stale, 1 modified");

    // Every fix command the report prints brings its location to current.
    for (const row of status.installs) if (row.fix !== null) expect(run(project, home, row.fix.split(" ").slice(1)).status, row.fix).toBe(0);
    const fixed = json<Status>(project, home, ["skill", "status"]);
    expect(fixed.ok).toBe(true);
    expect(fixed.counts).toEqual({ current: 6, stale: 0, modified: 0, missing: 7 });
    expect(run(project, home, ["skill", "status"]).stdout).toContain(`6 installed, all current with tk ${VERSION}`);
  });

  it("tk doctor carries an installs row; tk prime warns in one line only when something is stale", () => {
    const { project, home } = sandbox();
    expect(run(project, home, ["init"]).status).toBe(0);
    expect(run(project, home, ["doctor"]).stdout).toMatch(/Installs: +none installed/);
    const cleanPrime = json<{ text: string; warning?: string }>(project, home, ["prime"]);
    expect(cleanPrime.warning).toBeUndefined();
    expect(cleanPrime.text).not.toContain("⚠");

    run(project, home, ["skill", "install", "--local"]);
    run(project, home, ["onboard", "install"]);
    expect(run(project, home, ["doctor"]).stdout).toMatch(new RegExp(`Installs: +✓ 2 current \\(tk ${VERSION.replaceAll(".", "\\.")}\\)`));
    expect(json<{ installs: Status }>(project, home, ["doctor"]).installs.counts).toEqual({ current: 2, stale: 0, modified: 0, missing: 11 });
    expect(run(project, home, ["prime"]).stdout).not.toContain("⚠");

    // Same content under an older stamp is not stale: no nag.
    const skill = join(project, ".agents", "skills", "tasks", "SKILL.md");
    writeFileSync(skill, stampSkill(shippedSkill, "0.6.0"));
    expect(json<{ warning?: string }>(project, home, ["prime"]).warning).toBeUndefined();
    // A hand-edited install is the user's business: doctor shows it, prime stays quiet.
    writeFileSync(skill, `${stampSkill(shippedSkill, VERSION)}\nmy note\n`);
    expect(json<{ warning?: string }>(project, home, ["prime"]).warning).toBeUndefined();
    expect(run(project, home, ["doctor"]).stdout).toMatch(/Installs: +✓ 1 current, 1 modified — run: tk skill status/);

    // One stale install: one line naming it, both versions, and the fix.
    writeFileSync(skill, olderSkill("0.6.0"));
    const warning = `⚠ agents project skill is stale (0.6.0 → ${VERSION}) — run: tk skill install --local`;
    const prime = run(project, home, ["prime"]).stdout;
    expect(prime.trimEnd().split("\n").at(-1)).toBe(warning);
    expect(prime.match(/⚠/g)).toHaveLength(1);
    expect(json<{ text: string; warning?: string }>(project, home, ["prime"]).warning).toBe(warning);
    expect(run(project, home, ["doctor"]).stdout).toMatch(/Installs: +⚠ 1 current, 1 stale — run: tk skill status/);
    const doctor = json<{ ok: boolean; installs: Status }>(project, home, ["doctor"]);
    expect(doctor.installs.ok).toBe(false);
    expect(find(doctor.installs, "skill", "agents", "project").fix).toBe("tk skill install --local");

    // Two stale installs still make one line, with both fixes.
    const file = join(project, "AGENTS.md");
    const installed = readFileSync(file, "utf8");
    writeFileSync(file, `${installed.slice(0, installed.indexOf("<!-- BEGIN TK INTEGRATION"))}<!-- BEGIN TK INTEGRATION v:0.6.0 hash:${hash8("older guidance")} -->\nolder guidance\n${installed.slice(installed.indexOf("<!-- END TK INTEGRATION -->"))}`);
    const both = json<{ warning?: string }>(project, home, ["prime"]).warning!;
    expect(both).toBe(`⚠ 2 tk installs are stale (0.6.0 → ${VERSION}): agents project skill, AGENTS.md block — run: tk skill install --local && tk onboard install`);
    expect(both.split("\n")).toHaveLength(1);

    // Running the fixes clears the warning.
    run(project, home, ["skill", "install", "--local"]);
    run(project, home, ["onboard", "install"]);
    expect(json<{ warning?: string }>(project, home, ["prime"]).warning).toBeUndefined();
  });
});
