import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { invalidateForReview, isReviewFrame } from "../src/lib/live";

describe("review frames on /ws", () => {
  it("recognises {project, type: review, id}", () => {
    expect(isReviewFrame({ project: "p", type: "review", id: "t-1", reason: "worktree" })).toBe(true);
    expect(isReviewFrame({ project: "p", type: "task.update", seq: 3 })).toBe(false);
  });

  it("re-reads only that task's review data in that project", () => {
    const client = new QueryClient();
    const keys = [["rpc", "p-1", "review.taskview", { id: "t-1" }], ["rpc", "p-1", "review.taskview", { id: "t-2" }], ["rpc", "p-2", "review.taskview", { id: "t-1" }], ["rpc", "p-1", "board.get", {}]] as const;
    for (const key of keys) client.setQueryData(key, 1);
    invalidateForReview(client, { project: "p-1", type: "review", id: "t-1", reason: "branch" });
    expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true, false, false, false]);
  });
});
