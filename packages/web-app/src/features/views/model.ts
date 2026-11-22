/** Pure helpers shared by List, Board, Graph and Insights (the legacy page's `state`-free functions, ported unchanged). */
import type { BoardIssue as Issue } from "@/lib/rpc";

export const STATUS_NAME: Readonly<Record<string, string>> = {
  open: "Open", in_progress: "In progress", "ready-to-review": "Review", approved: "Approved", rejected: "Rejected", closed: "Closed", archived: "Icebox",
};
export const STATUS_COLOR: Readonly<Record<string, string>> = {
  open: "#3b82f6", in_progress: "#f59e0b", "ready-to-review": "#8b5cf6", approved: "#10b981", rejected: "#ef4444", closed: "#059669", archived: "#a3a3a3",
};
export const P_COLOR: readonly string[] = ["#ef4444", "#f59e0b", "#3b82f6", "#a3a3a3"];
/** Board columns in order; any other status is shown in a trailing `parked` column. */
export const COLUMNS: readonly string[] = ["open", "in_progress", "ready-to-review", "closed"];
export const FILTERS: readonly string[] = ["all", "open", "in_progress", "ready-to-review", "closed", "archived"];

export const blockerIds = (issue: Issue): readonly string[] => issue.dependencies.filter((edge) => edge.type === "blocks").map((edge) => edge.target);
/** Blocked: at least one `blocks` dependency that is not closed (a missing blocker does not block). */
export const isBlocked = (issue: Issue, all: readonly Issue[]): boolean =>
  blockerIds(issue).some((id) => all.some((other) => other.id === id && other.status !== "closed"));

/** The filter bar and the search box together: `archived` shows only archived, every other filter hides them; terms are ANDed over id, title, labels and assignee. */
export const matches = (issue: Issue, filter: string, query: string): boolean => {
  if (filter === "archived") { if (issue.status !== "archived") return false; }
  else {
    if (issue.status === "archived") return false;
    if (filter !== "all" && issue.status !== filter) return false;
  }
  if (query === "") return true;
  const hay = `${issue.id} ${issue.title} ${issue.labels.join(" ")} ${issue.assignee ?? ""}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((term) => hay.includes(term));
};

export const rowGlyph = (issue: Issue, all: readonly Issue[]): string =>
  issue.status === "closed" ? "✓" : isBlocked(issue, all) ? "⛔" : issue.status === "in_progress" ? "▶" : issue.status === "ready-to-review" ? "👀" : "⚡";

/** The sidebar counts: list = all, board = not closed, graph = with dependencies, review = reviewable. */
export const sideCounts = (issues: readonly Issue[], reviewableCount: number) => ({
  list: issues.length,
  board: issues.filter((issue) => issue.status !== "closed").length,
  graph: issues.filter((issue) => (issue.dependencies ?? []).length > 0).length,
  review: reviewableCount,
});
