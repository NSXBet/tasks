import { describe, expect, it } from "bun:test";
import { buildInbox, initialInboxFilter, isOpenWork, shortProjectKey, skippedLine } from "../src/index";

const issue = (id: string, title: string, status: string, updatedAt: string) => ({ id, title, status, updatedAt });
const result = {
  workspaces: [
    { key: "alpha-1a2b3c", path: "/p/alpha", value: [issue("a-1", "old", "open", "2026-01-01T00:00:00Z"), issue("a-2", "done", "closed", "2026-03-01T00:00:00Z")] },
    { key: "beta-4d5e6f", path: "/p/beta", value: [issue("b-1", "new", "in_progress", "2026-02-01T00:00:00Z"), issue("b-2", "later", "deferred", "2026-02-02T00:00:00Z"), issue("b-3", "gone", "archived", "2026-02-03T00:00:00Z")] },
  ],
  skipped: [{ key: "old-aaaaaa", path: "/p/old", error: { kind: "root_invalid", message: "gone" } }],
};

describe("inbox model", () => {
  it("keeps open work across projects, newest updated first, tagged with project and qualified id", () => {
    const { rows, skipped } = buildInbox(result);
    expect(rows.map((r) => r.qualifiedId)).toEqual(["beta-4d5e6f:b-1", "alpha-1a2b3c:a-1"]);
    expect(rows[0]).toMatchObject({ shortKey: "beta", id: "b-1", status: "in_progress", title: "new" });
    expect(skippedLine(skipped)).toBe("skipped 1: old (root_invalid)");
  });
  it("narrows to one project by key; null is all", () => {
    expect(buildInbox(result, "alpha-1a2b3c").rows.map((r) => r.id)).toEqual(["a-1"]);
    expect(buildInbox(result, null).rows).toHaveLength(2);
  });
  it("status set and short keys", () => {
    expect(["open", "in_progress", "ready-to-review", "approved", "rejected"].every((status) => isOpenWork({ status }))).toBe(true);
    expect(["closed", "archived", "deferred"].some((status) => isOpenWork({ status }))).toBe(false);
    expect(shortProjectKey("tasks-1a2b3c")).toBe("tasks");
    expect(shortProjectKey("plain")).toBe("plain");
  });
  it("initial filter: the registered project the front end started in, else all", () => {
    const ws = [{ key: "alpha-1a2b3c", path: "/p/alpha" }];
    expect(initialInboxFilter("/p/alpha", ws)).toBe("alpha-1a2b3c");
    expect(initialInboxFilter("/elsewhere", ws)).toBeNull();
    expect(initialInboxFilter(null, ws)).toBeNull();
    expect(skippedLine([])).toBeNull();
  });
});
