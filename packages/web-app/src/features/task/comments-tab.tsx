import type { RpcResult } from "@/lib/rpc";
import { useRpcQuery } from "@/lib/queries";
import { TaskThread } from "@/features/inbox/thread";
import { ThreadRow } from "./threads";
import type { TaskSearch } from "./search";

interface Props {
  readonly project: string;
  readonly issueId: string;
  readonly view: RpcResult<"review.taskview"> | undefined;
  readonly error: string | null;
  readonly search: TaskSearch;
}

/**
 * The task's messages (`message.list`): the agent's messages, their question cards and the replies, with the
 * same reply box and Send as the Inbox, so the conversation is visible on the task too (the chat proper, D9,
 * grows out of this tab later).
 */
export const MessagesSection = ({ project, issueId }: { readonly project: string; readonly issueId: string }) => {
  const list = useRpcQuery("message.list", { id: issueId }, { project });
  const messages = list.data?.messages ?? [];
  if (messages.length === 0) return null;
  const { counts } = list.data!;
  return (
    <section id="tMessages" className="flex flex-col gap-2" data-testid="task-messages">
      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">
        MESSAGES · {counts.total}
        <span className="ml-2 font-normal">{counts.openQuestions > 0 ? `${counts.openQuestions} open question${counts.openQuestions === 1 ? "" : "s"}` : `${counts.answered} answered`}</span>
        <a className="ml-2 font-normal underline" href={`/p/${encodeURIComponent(project)}/inbox?t=${encodeURIComponent(`${project}:${issueId}`)}`}>in the Inbox</a>
      </h3>
      <TaskThread project={project} task={issueId} messages={messages} />
    </section>
  );
};

/** Comments tab (2.4 items 27-31): the task's messages, then the review comments (read-only). */
export const CommentsTab = ({ project, issueId, view, error, search }: Props) => {
  const messages = <MessagesSection project={project} issueId={issueId} />;
  if (error !== null) return <div className="flex flex-col gap-4">{messages}<div className="p-4 text-sm text-muted-foreground">{error}</div></div>;
  if (view === undefined) return <div className="flex flex-col gap-4">{messages}<div className="p-4 text-sm text-muted-foreground">loading comments…</div></div>;
  const { rows, counts } = view.comments;
  return (
    <div className="flex flex-col gap-4">
      {messages}
      <section id="tComments" className="flex flex-col gap-1">
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">
          COMMENTS · {rows.length}
          <span className="ml-2 font-normal">{counts.label}</span>
        </h3>
        {rows.length === 0 ? <div className="p-2 text-sm text-muted-foreground">no review comments yet</div> : rows.map((row) => <ThreadRow key={row.id} project={project} issueId={issueId} row={row} review={search.review} />)}
        <p className="text-xs text-muted-foreground">one comments store — file, line, or evidence; each comment carries where it was made</p>
      </section>
    </div>
  );
};
