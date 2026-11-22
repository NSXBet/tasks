/** Routed review screens: the full diff page and the artifact views (file, evidence). */
import { Navigate, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useEffect } from "react";
import { useUi } from "@/store/ui";
import { Button } from "@/components/ui/button";
import { useRpcQuery } from "@/lib/queries";
import { currentBundle, taskPath } from "@/lib/project";
import { DiffReview } from "./diff-review";
import { EvidenceView } from "./evidence-view";
import { FileView } from "./file-view";

/** Reviewable rule: the task has a branch and a pinned changeset base (`tk work`). */
export const isReviewable = (issue: { readonly branch?: unknown; readonly metadata?: unknown }): boolean => {
  const metadata = issue.metadata as { changeset?: { base?: unknown } } | null | undefined;
  return typeof issue.branch === "string" && issue.branch !== "" && typeof metadata?.changeset?.base === "string" && metadata.changeset.base !== "";
};

const Empty = ({ children }: { readonly children: React.ReactNode }) => <div className="p-6 text-sm text-muted-foreground" role="status">{children}</div>;

/** `/p/$key/tasks/$id/diff[?file=]`. Remounts only when project, task or `file` changes, never on a data refresh. */
export const DiffPage = () => {
  const { key, id } = useParams({ from: "/p/$key/tasks/$id/diff" });
  const { file } = useSearch({ from: "/p/$key/tasks/$id/diff" });
  const navigate = useNavigate();
  useEffect(() => { useUi.getState().select(key, id); }, [key, id]);
  const issue = useRpcQuery("issue.show", { id }, { project: key });
  let body: React.ReactNode;
  if (issue.isPending) body = <Empty>loading review…</Empty>;
  else if (issue.isError) body = (
    <div className="flex flex-col items-start gap-2 p-6 text-sm"><div role="alert">{issue.error.message}</div><Button size="sm" variant="outline" onClick={() => void issue.refetch()}>retry</Button></div>
  );
  else if (!isReviewable(issue.data)) body = <Empty>no changes to review yet on {id} — it needs a branch and a changeset base (<code>tk work</code>)</Empty>;
  else body = (
    <DiffReview
      key={`diff\0${key}\0${id}\0${file ?? ""}`}
      project={key}
      issueId={id}
      initialFile={file}
      onOpenFile={(path) => void navigate({ to: "/p/$key/tasks/$id/file", params: { key, id }, search: { path, review: currentBundle() } })}
    />
  );
  return body;
};

/** `/p/$key/tasks/$id/file?path=` (CODE or DOC) or `?evidence=` (EVIDENCE); neither falls back to the task view. */
export const FilePage = () => {
  const { key, id } = useParams({ from: "/p/$key/tasks/$id/file" });
  const { path, evidence } = useSearch({ from: "/p/$key/tasks/$id/file" });
  useEffect(() => { useUi.getState().select(key, id); }, [key, id]);
  if (evidence !== undefined && evidence !== "") return <EvidenceView key={`${key}\0${id}\0${evidence}`} project={key} issueId={id} evidenceId={evidence} />;
  if (path !== undefined && path !== "") return <FileView key={`${key}\0${id}\0${path}`} project={key} issueId={id} path={path} />;
  return <Navigate to={taskPath(key, id)} search={{ review: currentBundle() }} replace />;
};
