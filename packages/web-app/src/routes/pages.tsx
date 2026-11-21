import { Link, useParams } from "@tanstack/react-router";
import { useRpcQuery } from "@/lib/queries";
import { legacyTaskPath } from "@/lib/project";

const Page = ({ title, children }: { readonly title: string; readonly children?: React.ReactNode }) => (
  <section className="p-6">
    <h1 className="text-xl font-semibold">{title}</h1>
    <div className="mt-3 text-sm text-muted-foreground">{children}</div>
  </section>
);

export const WelcomePage = () => (
  <Page title="tk web">
    <p>The new app is a skeleton: Inbox and Review arrive in the next steps. List, Board, Graph and Insights are on the legacy page for now.</p>
  </Page>
);
export const InboxPage = () => <Page title="Inbox">Placeholder: the cross-project inbox lands here.</Page>;
export const ReviewPage = () => <Page title="Review">Placeholder: review moves over from the legacy page.</Page>;

export const ProjectPage = () => {
  const { key } = useParams({ from: "/p/$key" });
  return <Page title={`Project ${key}`} />;
};

/** `/p/$key/tasks/$id`: proves the typed client end to end by showing the task's title. */
export const TaskPage = () => {
  const { key, id } = useParams({ from: "/p/$key/tasks/$id" });
  const task = useRpcQuery("issue.show", { id }, { project: key });
  return (
    <Page title={task.data !== undefined ? task.data.title : id}>
      {task.isPending ? <p>Loading…</p> : null}
      {task.isError ? <p role="alert">Could not load {id}: {task.error.message}</p> : null}
      {task.data !== undefined ? <p data-testid="task-id">{task.data.id}</p> : null}
      <p className="mt-4">
        <a className="underline" href={legacyTaskPath(id)}>Open the full task view (legacy page)</a>
        {" · "}
        <Link className="underline" to="/inbox">Inbox</Link>
      </p>
    </Page>
  );
};
