import { describe, expect, it } from "vitest";
import { byUpdatedDesc, mergeFanoutLists, type FanoutEnvelope } from "../src/index.js";

type Item = { id: string; title: string; updatedAt?: string | Date };
const env = (workspaces: FanoutEnvelope<Item[]>["workspaces"], skipped: FanoutEnvelope<Item[]>["skipped"] = []): FanoutEnvelope<Item[]> => ({ workspaces, skipped });

describe("mergeFanoutLists", () => {
  const a = { key: "a-111111", path: "/a" };
  const b = { key: "b-222222", path: "/b" };

  it("tags items with project and qualified id, keeping fields", () => {
    const out = mergeFanoutLists(env([{ ...a, value: [{ id: "t-1", title: "x", updatedAt: "2026-01-01T00:00:00Z" }] }]));
    expect(out.items).toEqual([{ id: "t-1", title: "x", updatedAt: "2026-01-01T00:00:00Z", project: a, qualifiedId: "a-111111:t-1" }]);
  });

  it("sorts most recently updated first across projects (strings and Dates)", () => {
    const out = mergeFanoutLists(env([
      { ...a, value: [{ id: "1", title: "", updatedAt: "2026-01-01T00:00:00Z" }, { id: "3", title: "", updatedAt: new Date("2026-03-01") }] },
      { ...b, value: [{ id: "2", title: "", updatedAt: "2026-02-01T00:00:00Z" }, { id: "4", title: "" }] },
    ]));
    expect(out.items.map((i) => i.qualifiedId)).toEqual(["a-111111:3", "b-222222:2", "a-111111:1", "b-222222:4"]);
  });

  it("is stable on ties (registry order, then in-workspace order)", () => {
    const u = "2026-01-01T00:00:00Z";
    const out = mergeFanoutLists(env([
      { ...a, value: [{ id: "1", title: "", updatedAt: u }, { id: "2", title: "", updatedAt: u }] },
      { ...b, value: [{ id: "3", title: "", updatedAt: u }] },
    ]));
    expect(out.items.map((i) => i.id)).toEqual(["1", "2", "3"]);
  });

  it("accepts a custom comparator", () => {
    const out = mergeFanoutLists(env([{ ...a, value: [{ id: "b", title: "" }, { id: "a", title: "" }] }, { ...b, value: [{ id: "c", title: "" }] }]),
      (x, y) => x.id.localeCompare(y.id));
    expect(out.items.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(byUpdatedDesc(out.items[0]!, out.items[1]!)).toBe(0);
  });

  it("passes skipped through and handles empty input", () => {
    const skipped = [{ key: "c-333333", path: "/c", error: { kind: "x", message: "boom" } }];
    expect(mergeFanoutLists(env([], skipped))).toEqual({ items: [], skipped });
  });
});
