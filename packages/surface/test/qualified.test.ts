import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordWorkspace, workspaceKey } from "../src/registry";
import { formatQualifiedId, parseQualifiedId, QualifiedIdError, resolveWorkspaceKey, tryResolveQualified } from "../src/qualified";

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "tk-qualified-")); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const workspace = (name: string): string => { const root = join(tmp(), name); mkdirSync(join(root, ".tasks"), { recursive: true }); return root; };

describe("qualified task ids", () => {
  it("parses and formats <key>:<id>; plain ids and free text are not qualified", () => {
    expect(parseQualifiedId("proj-1a2b3c:tk-9f.1")).toEqual({ key: "proj-1a2b3c", id: "tk-9f.1" });
    expect(formatQualifiedId("proj-1a2b3c", "tk-9f")).toBe("proj-1a2b3c:tk-9f");
    for (const text of ["tk-9f", ":tk-9", "proj:", "fix: thing", "http://x/y", "a:b:c/d"]) expect(parseQualifiedId(text)).toBeNull();
  });

  it("resolves exact keys and unique folder/prefix matches; unknown and ambiguous are clear errors", async () => {
    const env = { TK_STATE_DIR: tmp() };
    const a = workspace("alpha"); const b = workspace("beta"); const c1 = workspace("twin"); const c2 = workspace("twin");
    for (const root of [a, b, c1, c2]) await recordWorkspace(root, env);
    expect((await resolveWorkspaceKey(workspaceKey(a), env)).path).toBe(a);
    expect((await resolveWorkspaceKey("beta", env)).path).toBe(b);
    expect((await resolveWorkspaceKey("alp", env)).path).toBe(a);
    await expect(resolveWorkspaceKey("nope", env)).rejects.toThrow(/unknown workspace key "nope"/);
    await expect(resolveWorkspaceKey("twin", env)).rejects.toThrow(/ambiguous workspace key "twin"/);
    await expect(resolveWorkspaceKey("twin", env)).rejects.toBeInstanceOf(QualifiedIdError);
    expect((await resolveWorkspaceKey(workspaceKey(c2), env)).path).toBe(c2);
  });

  it("tryResolveQualified: registered qualifiers resolve; unknown bare text is left alone; unknown full keys error", async () => {
    const env = { TK_STATE_DIR: tmp() };
    const a = workspace("alpha");
    await recordWorkspace(a, env);
    const hit = await tryResolveQualified(`${workspaceKey(a)}:tk-1`, env);
    expect(hit?.id).toBe("tk-1");
    expect(hit?.workspace.path).toBe(a);
    expect((await tryResolveQualified("alpha:tk-2", env))?.id).toBe("tk-2");
    expect(await tryResolveQualified("tk-1", env)).toBeNull();
    expect(await tryResolveQualified("note:something", env)).toBeNull();
    await expect(tryResolveQualified("gone-abcdef:tk-1", env)).rejects.toThrow(/unknown workspace key/);
  });
});
