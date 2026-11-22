import { useUi } from "@/store/ui";
import { Empty, ViewFrame } from "./parts";
import { blockerIds } from "./model";
import { useIssues } from "./use-issues";

/** `/p/<key>/graph`: the selected task (else the first open one) with what blocks it and what it blocks; clicking a node re-centers. */
export const GraphPage = ({ project }: { readonly project: string }) => {
  const { board, all } = useIssues(project);
  const selected = useUi((state) => state.selected);
  const select = useUi((state) => state.select);
  const center = all.find((issue) => selected?.project === project && issue.id === selected.id) ?? all.find((issue) => issue.status !== "closed") ?? all[0];
  const node = (id: string, title: string, stem: string, isCenter: boolean) => (
    <button key={id} type="button" data-id={id} className={`gnode flex items-center gap-2 rounded-md border px-3 py-1 text-left text-sm ${isCenter ? "border-ring bg-accent" : "border-border"}`} onClick={() => select(project, id)}>
      <span className="font-mono text-muted-foreground">{stem}</span><span className="font-mono text-xs">{id}</span><span>{title}</span>
    </button>
  );
  return (
    <ViewFrame project={project} filters={false}>
      {board.isPending ? <Empty>loading…</Empty> : center === undefined ? <Empty>no issues yet</Empty> : (() => {
        const up = blockerIds(center).map((id) => all.find((issue) => issue.id === id)).filter((issue) => issue !== undefined);
        const down = all.filter((issue) => issue.dependencies.some((edge) => edge.type === "blocks" && edge.target === center.id));
        return (
          <div className="flex max-w-2xl flex-col gap-2 p-4" data-testid="graph">
            <h3 className="text-sm font-semibold">▲ blocked by</h3>
            {up.length > 0 ? up.map((issue, ix) => node(issue.id, issue.title, ix === up.length - 1 ? "└─" : "├─", false)) : <div className="text-sm text-muted-foreground">nothing blocks {center.id}</div>}
            <h3 className="text-sm font-semibold" data-testid="graph-center">{center.id} · {center.title}</h3>
            <h3 className="text-sm font-semibold">▼ blocks</h3>
            {down.length > 0 ? down.map((issue, ix) => node(issue.id, issue.title, ix === down.length - 1 ? "└─" : "├─", false)) : <div className="text-sm text-muted-foreground">{center.id} blocks nothing</div>}
            <h3 className="text-sm font-semibold">metrics</h3>
            <div className="text-sm text-muted-foreground">deps {center.dependencyCount} · dependents {center.dependentCount} · click a node to re-center</div>
          </div>
        );
      })()}
    </ViewFrame>
  );
};
