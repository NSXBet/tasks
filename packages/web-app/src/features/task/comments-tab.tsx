import type { RpcResult } from "@/lib/rpc";
import { ThreadRow } from "./threads";
import type { TaskSearch } from "./search";

interface Props {
  readonly project: string;
  readonly issueId: string;
  readonly view: RpcResult<"review.taskview"> | undefined;
  readonly error: string | null;
  readonly search: TaskSearch;
}

/** Comments tab (2.4 items 27-31): read-only. */
export const CommentsTab = ({ project, issueId, view, error, search }: Props) => {
  if (error !== null) return <div className="p-4 text-sm text-muted-foreground">{error}</div>;
  if (view === undefined) return <div className="p-4 text-sm text-muted-foreground">loading comments…</div>;
  const { rows, counts } = view.comments;
  return (
    <section id="tComments" className="flex flex-col gap-1">
      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">
        COMMENTS · {rows.length}
        <span className="ml-2 font-normal">{counts.label}</span>
      </h3>
      {rows.length === 0 ? <div className="p-2 text-sm text-muted-foreground">no review comments yet</div> : rows.map((row) => <ThreadRow key={row.id} project={project} issueId={issueId} row={row} review={search.review} />)}
      <p className="text-xs text-muted-foreground">one comments store — file, line, or evidence; each comment carries where it was made</p>
    </section>
  );
};
