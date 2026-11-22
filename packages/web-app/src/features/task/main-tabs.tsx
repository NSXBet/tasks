import { Link } from "@tanstack/react-router";
import { tabTriggerClass, TabsList } from "@/components/ui/tabs";
import type { RpcResult } from "@/lib/rpc";
import { useRpcQuery } from "@/lib/queries";
import { MAIN_TABS, mainTabOf, tabSearch, type MainTab, type TaskSearch } from "./search";

const LABEL: Readonly<Record<MainTab, string>> = { evidence: "EVIDENCE", diff: "DIFF", comments: "COMMENTS" };

interface Props {
  readonly project: string;
  readonly id: string;
  readonly search: TaskSearch;
  readonly evidenceCount: number;
  readonly view: RpcResult<"review.taskview"> | undefined;
}

/** `EVIDENCE · n` (⚠ if 0), `DIFF · N files`, `COMMENTS · n` as `?tab=` links (item 13). */
export const MainTabs = ({ project, id, search, evidenceCount, view }: Props) => {
  const files = (view?.changes ?? []).filter((row) => row.kind === "file").length;
  const messages = useRpcQuery("message.list", { id }, { project }).data?.counts;
  const counts: Record<MainTab, string> = {
    evidence: String(evidenceCount),
    diff: view === undefined ? "" : `${files} file${files === 1 ? "" : "s"}`,
    comments: view === undefined ? "" : `${view.comments.rows.length}${messages !== undefined && messages.total > 0 ? ` · ✉ ${messages.total}` : ""}`,
  };
  const current = mainTabOf(search);
  return (
    <div className="flex items-end justify-between">
      <TabsList aria-label="task main">
        {MAIN_TABS.map((tab) => (
          <Link
            key={tab}
            to="/p/$key/tasks/$id"
            params={{ key: project, id }}
            search={tabSearch(search, tab)}
            role="tab"
            id={`mtab-${tab}`}
            aria-controls="tPanel"
            aria-selected={tab === current}
            className={tabTriggerClass(tab === current)}
          >
            {LABEL[tab]}
            {counts[tab] !== "" ? ` · ${counts[tab]}` : ""}
            {tab === "comments" && messages !== undefined && messages.openQuestions > 0 ? <span className="ml-1 h-2 w-2 rounded-full bg-primary" title={`${messages.openQuestions} open question(s)`} /> : null}
            {tab === "evidence" && evidenceCount === 0 ? <span className="text-amber-500" title="no evidence on this task">⚠</span> : null}
          </Link>
        ))}
      </TabsList>
      <span className="pb-2 text-xs text-muted-foreground"><kbd className="rounded border border-border px-1">t</kbd> cycles</span>
    </div>
  );
};
