/**
 * `/review` and `/p/<key>/review` (inventory 1 and 2.2 item 1): never a resting address. It replaces itself
 * with the full diff page of the selected reviewable task, else the first reviewable one; an unknown or
 * unreviewable selection falls back to the first. With a `?review=` bundle the candidates are the bundle's
 * tasks in bundle order (qualified entries may name other projects). The project is the address's, else the
 * one `tk web` serves. Nothing reviewable: the empty state.
 */
import { useQueries } from "@tanstack/react-query";
import { Link, Navigate, useSearch } from "@tanstack/react-router";
import { useMemo } from "react";
import { parseBundle, qualify, type TaskRef } from "@/features/task/bundle";
import { reviewable } from "@/features/task/format";
import { rpc } from "@/lib/rpc";
import { rpcKey } from "@/lib/queries";
import { useServerProject } from "@/lib/session";
import { useUi } from "@/store/ui";

const Empty = ({ children, project }: { readonly children: React.ReactNode; readonly project?: string | null }) => (
  <div className="flex flex-col gap-2 p-6 text-sm text-muted-foreground" role="status">
    <nav aria-label="breadcrumb" className="text-xs">{project != null ? <Link to="/p/$key/list" params={{ key: project }} className="hover:underline">tasks</Link> : <span>tasks</span>} › <span className="text-foreground">review</span></nav>
    <div>{children}</div>
  </div>
);

export const ReviewRedirect = ({ projectKey }: { readonly projectKey?: string | undefined }) => {
  const search = useSearch({ strict: false }) as { review?: string };
  const server = useServerProject();
  const project = projectKey ?? server;
  const selected = useUi((state) => state.selected);
  const bundle = useMemo(() => (project === null ? null : parseBundle(search.review, project)), [search.review, project]);
  const projects = useMemo(() => (project === null ? [] : [...new Set([project, ...(bundle ?? []).map((ref) => ref.project)])]), [project, bundle]);
  const boards = useQueries({
    queries: projects.map((key) => ({ queryKey: rpcKey(key, "board.get", {}), queryFn: ({ signal }: { signal: AbortSignal }) => rpc("board.get", {}, { project: key, signal }) })),
  });
  if (project === null || boards.some((board) => board.isPending)) return <Empty project={project}>loading review…</Empty>;
  const failed = boards.find((board) => board.isError);
  if (failed?.error !== undefined && failed.error !== null) return <Empty project={project}>could not load the board: {failed.error.message}</Empty>;

  const issuesOf = (key: string) => boards[projects.indexOf(key)]?.data?.issues ?? [];
  const candidates: TaskRef[] = (bundle ?? issuesOf(project).map((issue): TaskRef => ({ project, id: issue.id })))
    .filter((ref) => { const issue = issuesOf(ref.project).find((candidate) => candidate.id === ref.id); return issue !== undefined && reviewable(issue); });
  if (candidates.length === 0) return <Empty project={project}>no reviewable issues — an issue needs a branch and a changeset base (set via <code>tk work</code> or the CLI)</Empty>;
  const target = (selected === null ? undefined : candidates.find((ref) => qualify(ref) === qualify(selected))) ?? candidates[0]!;
  return <Navigate to="/p/$key/tasks/$id/diff" params={{ key: target.project, id: target.id }} search={{ review: search.review }} replace />;
};
