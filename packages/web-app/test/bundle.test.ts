import { describe, expect, it } from "vitest";
import { parseBundle, qualify, rowOf, tasksColumn, verdictRows } from "../src/features/task/bundle";
import { mainTabOf, tabSearch, validateTaskSearch } from "../src/features/task/search";
import { issue } from "./task-helpers";

const P = "p-1";
const rows = [["a", "open"], ["b", "ready-to-review"], ["c", "approved"], ["d", "closed"], ["e", "in_progress"]].map(([id, status]) => rowOf(P, issue(id!, { status }) as never));

describe("review bundle", () => {
  it("parses ids and qualified ids, dropping blanks and duplicates", () => {
    expect(parseBundle("b, a,,b,other:z", P)?.map(qualify)).toEqual(["p-1:b", "p-1:a", "other:z"]);
    expect(parseBundle(undefined, P)).toBeNull();
    expect(parseBundle(" , ", P)).toBeNull();
  });

  it("REVIEW lists the bundle in order plus the shown task; ALL lists working tasks", () => {
    const bundle = parseBundle("c,b", P)!;
    const review = tasksColumn(rows, bundle, "review", { project: P, id: "b" });
    expect(review.shown.map((r) => r.taskId)).toEqual(["c", "b"]);
    expect(review.reviewing).toBe(true);
    expect(tasksColumn(rows, bundle, "review", { project: P, id: "a" }).shown.map((r) => r.taskId)).toEqual(["c", "b", "a"]);
    const all = tasksColumn(rows, bundle, "all", { project: P, id: "b" });
    expect(all.shown.map((r) => r.taskId)).toEqual(["a", "b", "c", "e"]);
    expect(all.workingCount).toBe(4);
    expect(all.reviewing).toBe(false);
  });

  it("without a bundle the column is the working tasks (closed leaves it, unless shown)", () => {
    expect(tasksColumn(rows, null, "review", { project: P, id: "a" }).shown.map((r) => r.taskId)).toEqual(["a", "b", "c", "e"]);
    expect(tasksColumn(rows, null, "review", { project: P, id: "d" }).shown.map((r) => r.taskId)).toEqual(["a", "b", "c", "e", "d"]);
  });

  it("approve walks the shown list, stopping only on the bundle's undecided tasks", () => {
    const bundle = parseBundle("b,c,e", P)!;
    const model = tasksColumn(rows, bundle, "all", { project: P, id: "b" });
    expect(verdictRows(model, { project: P, id: "b" }).map((r) => r.taskId)).toEqual(["b", "c", "e"]);
    expect(verdictRows(tasksColumn(rows, null, "review", { project: P, id: "b" }), { project: P, id: "b" })).toEqual([]);
  });
});

describe("task search (URL state)", () => {
  it("validates tab, evidence and review; evidence is the default tab", () => {
    expect(validateTaskSearch({ tab: "diff", evidence: "ev-aaaaaa", review: "a,b" })).toEqual({ tab: "diff", evidence: "ev-aaaaaa", review: "a,b" });
    expect(validateTaskSearch({ tab: "nope", review: 12 })).toEqual({ tab: undefined, evidence: undefined, review: "12" });
    expect(mainTabOf({})).toBe("evidence");
    expect(tabSearch({ review: "a,b", tab: "diff" }, "evidence", "ev-1")).toEqual({ tab: undefined, evidence: "ev-1", review: "a,b" });
    expect(tabSearch({ review: "a,b" }, "comments")).toEqual({ tab: "comments", evidence: undefined, review: "a,b" });
  });
});
