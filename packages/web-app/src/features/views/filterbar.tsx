import { Badge } from "@/components/ui/badge";
import { useRpcQuery } from "@/lib/queries";
import { useViews } from "@/store/views";
import { FILTERS, STATUS_NAME } from "./model";

/** The status chips over List, Board and Insights: All, Open, In progress, Review, Closed, Icebox, each with its count. */
export const FilterBar = ({ project }: { readonly project: string }) => {
  const filter = useViews((state) => state.filter);
  const setFilter = useViews((state) => state.setFilter);
  const board = useRpcQuery("board.get", {}, { project });
  const issues = board.data?.issues ?? [];
  return (
    <div className="flex flex-wrap gap-2 border-b border-border px-4 py-2" role="toolbar" aria-label="status filter" data-testid="filterbar">
      {FILTERS.map((name) => {
        const n = name === "all" ? issues.length : issues.filter((issue) => issue.status === name).length;
        const on = filter === name;
        return (
          <button key={name} type="button" data-filter={name} aria-pressed={on} onClick={() => setFilter(name)}>
            <Badge variant={on ? "default" : "outline"} className="cursor-pointer rounded-full">{name === "all" ? "All" : STATUS_NAME[name] ?? name}<span className="opacity-70">{n}</span></Badge>
          </button>
        );
      })}
    </div>
  );
};
