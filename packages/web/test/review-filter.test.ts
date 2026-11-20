/**
 * The shell (app.html) is plain browser JS and cannot import `@tasks/domain`, so it mirrors the review
 * filter's pure rules between the `review-filter:begin` / `review-filter:end` markers. This runs that
 * exact block next to the domain functions over the same rows: the mirror cannot drift unnoticed.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nextToReview, reviewQueue, reviewTally, reviewVerdictOf } from "@tasks/domain";

interface Row { readonly id: string; readonly status: string }
interface Mirror {
  reviewVerdictOf(status: string): string;
  reviewQueue(ids: readonly string[], issues: readonly Row[]): Row[];
  reviewTally(rows: readonly Row[]): { total: number; approved: number; rejected: number; left: number };
  nextToReview(rows: readonly Row[], currentId: string): Row | null;
}

const mirror = (): Mirror => {
  const html = readFileSync(join(import.meta.dir, "../src/app.html"), "utf8");
  const block = /\/\* review-filter:begin[\s\S]*?\*\/([\s\S]*?)\/\* review-filter:end \*\//.exec(html);
  if (block === null) throw new Error("app.html lost its review-filter block");
  return new Function(`${block[1]}; return { reviewVerdictOf, reviewQueue, reviewTally, nextToReview };`)() as Mirror;
};

const STATUSES = ["open", "in_progress", "ready-to-review", "approved", "rejected", "closed", "archived", "deferred", ""];
const issues: Row[] = STATUSES.map((status, index) => ({ id: `t-${index}`, status }));
const bundles: readonly (readonly string[])[] = [
  [],
  ["t-2"],
  ["t-3", "t-2", "t-4"],
  ["t-8", "t-0", "nope", " t-2 ", "t-0", "", "t-5", "t-3"],
  issues.map((issue) => issue.id),
  [...issues.map((issue) => issue.id)].reverse(),
];

describe("app.html review-filter block mirrors @tasks/domain", () => {
  const shell = mirror();
  it("verdict of a status", () => {
    for (const status of STATUSES) expect(shell.reviewVerdictOf(status)).toBe(reviewVerdictOf(status));
  });
  it("queue, tally and approve → next agree for every bundle and every current task", () => {
    for (const ids of bundles) {
      const rows = reviewQueue(ids, issues);
      expect(shell.reviewQueue(ids, issues)).toEqual(rows);
      expect(shell.reviewTally(rows)).toEqual(reviewTally(rows));
      for (const current of [...issues.map((issue) => issue.id), "nope"]) {
        expect(shell.nextToReview(rows, current)).toEqual(nextToReview(rows, current));
      }
    }
  });
});
