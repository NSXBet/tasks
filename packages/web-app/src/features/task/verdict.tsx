import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { reviewVerdictOf } from "@tasks/domain/review-record";
import type { Row } from "./bundle";

export const VERDICT_STATUSES: readonly string[] = ["ready-to-review", "approved", "rejected"];

interface Props {
  readonly status: string;
  /** Where approve lands next (decided before the write), or null. */
  readonly next: Row | null;
  readonly busy: boolean;
  readonly onVerdict: (status: "approved" | "rejected") => void;
}

/** Verdict row (2.4 items 32-38): shown for ready-to-review, approved, rejected; status change only. */
export const VerdictRow = ({ status, next, busy, onVerdict }: Props) => {
  if (!VERDICT_STATUSES.includes(status)) return null;
  const is = reviewVerdictOf(status);
  return (
    <div id="tVerdictRow" className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
      <Button className={cn(is === "approved" && "ring-2 ring-emerald-500")} variant="outline" disabled={is === "approved" || busy} data-verdict="approved" onClick={() => onVerdict("approved")}>
        {is === "approved" ? "✓ approved" : next !== null ? "✓ approve → next" : "✓ approve"}
      </Button>
      <Button className={cn(is === "rejected" && "ring-2 ring-red-500")} variant="outline" disabled={is === "rejected" || busy} data-verdict="rejected" onClick={() => onVerdict("rejected")}>
        {is === "rejected" ? "✕ rejected" : "✕ reject"}
      </Button>
      <span className="text-xs text-muted-foreground">
        verdict lands on this task only{next !== null ? ` · approve moves to ${next.issue.title}, next in the filtered list` : ""}
      </span>
    </div>
  );
};
