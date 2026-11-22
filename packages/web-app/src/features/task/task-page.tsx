import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import type { BoardIssue as Issue } from "@/lib/rpc";
import { nextToReview, stepTask } from "@tasks/domain/review-record";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { TabsContent } from "@/components/ui/tabs";
import { rpc } from "@/lib/rpc";
import { rpcKey, useRpcQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { toast } from "@/store/toast";
import { useUi } from "@/store/ui";
import { useTaskModal } from "@/features/modal/task-modal";
import { parseBundle, qualify, rowOf, tasksColumn, verdictRows, type Row, type TaskRef } from "./bundle";
import { CommentsTab } from "./comments-tab";
import { DiffTabMount } from "./diff-mount";
import { Doors } from "./doors";
import { EvidenceTab, evidenceIndex, evidenceItems } from "./evidence-tab";
import { reviewable } from "./format";
import { TaskHead } from "./head";
import { useTaskKeys } from "./keys";
import { MainTabs } from "./main-tabs";
import { Rail } from "./rail";
import { MAIN_TABS, mainTabOf, tabSearch } from "./search";
import { TasksColumn } from "./tasks-column";
import { modeFor, useTaskUi } from "./ui-store";
import { VerdictRow } from "./verdict";
import { ArtifactOverlays, useDiffModalOpen } from "@/review/overlays";

const FROM = "/p/$key/tasks/$id" as const;

/** The task view at `/p/<key>/tasks/<id>` (inventory 2.4). The URL is the state: `?tab=`, `?evidence=`, `?review=`. */
export const TaskPage = () => {
  const { key: project, id } = useParams({ from: FROM });
  const search = useSearch({ from: FROM });
  const navigate = useNavigate();
  const client = useQueryClient();
  const taskModal = useTaskModal();
  const [verdictBusy, setVerdictBusy] = useState(false);

  const bundle = useMemo(() => parseBundle(search.review, project), [search.review, project]);
  // Other projects' bundle members come from their own boards (a bundle may span projects).
  const foreign = useMemo(() => [...new Set((bundle ?? []).filter((ref) => ref.project !== project).map((ref) => ref.project))], [bundle, project]);

  const board = useRpcQuery("board.get", {}, { project });
  const taskview = useRpcQuery("review.taskview", { id }, { project });
  const foreignBoards = useQueries({
    queries: foreign.map((other) => ({ queryKey: rpcKey(other, "board.get", {}), queryFn: ({ signal }: { signal: AbortSignal }) => rpc("board.get", {}, { project: other, signal }) })),
  });

  const issues = board.data?.issues;
  const issue: Issue | undefined = issues?.find((candidate) => candidate.id === id);
  const view = taskview.data;

  // The record moved (comment, attach, finish) since the payload was read: read it again.
  const seenUpdate = useRef<string | null>(null);
  const updatedAt = issue === undefined ? null : String(issue.updatedAt);
  useEffect(() => {
    if (updatedAt !== null && seenUpdate.current !== null && seenUpdate.current !== updatedAt) void taskview.refetch();
    seenUpdate.current = updatedAt;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updatedAt]);

  const uiMode = useTaskUi((state) => modeFor(state, search.review));
  const setMode = useTaskUi((state) => state.setMode);

  const shown: TaskRef = { project, id };
  const pool: Row[] = useMemo(() => {
    const own = (issues ?? []).map((candidate) => rowOf(project, candidate));
    const others: Row[] = [];
    foreign.forEach((other, index) => {
      const refs = (bundle ?? []).filter((ref) => ref.project === other);
      for (const candidate of foreignBoards[index]?.data?.issues ?? []) if (refs.some((ref) => ref.id === candidate.id)) others.push(rowOf(other, candidate));
    });
    return [...own, ...others];
  }, [issues, project, foreign, foreignBoards, bundle]);
  const model = useMemo(() => tasksColumn(pool, bundle, uiMode, shown), [pool, bundle, uiMode, project, id]); // eslint-disable-line react-hooks/exhaustive-deps

  const items = issue === undefined ? [] : evidenceItems(issue, view);
  const tab = mainTabOf(search);

  const goTask = (ref: TaskRef): void => {
    void navigate({ to: FROM, params: { key: ref.project, id: ref.id }, search: { review: search.review } });
  };
  const goTab = (next: "evidence" | "diff" | "comments"): void => {
    void navigate({ to: FROM, params: { key: project, id }, search: tabSearch(search, next) });
  };
  const rowRef = (taskId: string): TaskRef | null => {
    const row = model.shown.find((candidate) => candidate.id === taskId);
    return row === undefined ? null : { project: row.project, id: row.taskId };
  };

  useEffect(() => { useUi.getState().select(project, id); }, [project, id]);
  useTaskKeys({
    tab,
    cycleTab: () => goTab(MAIN_TABS[(MAIN_TABS.indexOf(tab) + 1) % MAIN_TABS.length]!),
    step: (delta) => {
      const target = stepTask(model.shown, qualify(shown), delta);
      const ref = target === null ? null : rowRef(target);
      if (ref !== null) goTask(ref);
    },
    openModal: () => taskModal.open(id),
    stepEvidence: (delta) => {
      if (items.length < 2) return;
      const next = items[(evidenceIndex(items, search.evidence) + delta + items.length) % items.length]!;
      // A pick rewrites the address in place: no history entry per image.
      void navigate({ to: FROM, params: { key: project, id }, search: { evidence: next.id, review: search.review }, replace: true });
    },
  });

  const setVerdict = async (status: "approved" | "rejected"): Promise<void> => {
    if (verdictBusy || issue === undefined) return;
    // Decided before the write: the next task still left in the filtered list (approve only).
    const next = status === "approved" ? nextToReview(verdictRows(model, shown), qualify(shown)) : null;
    setVerdictBusy(true);
    let done = false;
    try {
      await rpc("issue.update", { id, status }, { project });
      done = true;
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "verdict failed", true);
    }
    setVerdictBusy(false);
    await client.invalidateQueries({ queryKey: ["rpc"] });
    if (done && next !== null) goTask({ project: next.project, id: next.taskId });
  };

  // While the diff modal is open the task view does not re-render (inventory 2.3 item 3): the last tree stays.
  const modalOpen = useDiffModalOpen();
  const lastTree = useRef<ReactElement | null>(null);
  if (modalOpen && lastTree.current !== null) return lastTree.current;

  if (board.isError) {
    return (
      <div className="p-6 text-sm" role="alert">
        Could not load the board: {board.error.message}{" "}
        <Button size="sm" variant="outline" onClick={() => void board.refetch()}>retry</Button>
      </div>
    );
  }
  if (issue === undefined) {
    return <div className="p-6 text-sm text-muted-foreground">{board.isPending ? "Loading…" : `no task ${id}`}</div>;
  }

  const canReview = reviewable(issue);
  const viewError = taskview.isError ? taskview.error.message : null;
  const next = issue.status === "approved" ? null : nextToReview(verdictRows(model, shown), qualify(shown));
  const panelTab = tab;

  const tree = (
    <div
      data-testid="task-view"
      data-task={id}
      className={cn("grid min-h-screen grid-cols-1 lg:grid-cols-[14rem_minmax(0,1fr)_22rem]", bundle !== null && "lg:grid-cols-[18rem_minmax(0,1fr)_22rem]")}
    >
      <TasksColumn model={model} shown={shown} search={search} onMode={(mode) => setMode(search.review ?? "", mode)} />
      <div className="flex min-w-0 flex-col gap-4 p-4">
        <TaskHead project={project} issue={issue} view={view} />
        <MainTabs project={project} id={id} search={search} evidenceCount={items.length} view={view} />
        <TabsContent id="tPanel" aria-labelledby={`mtab-${panelTab}`}>
          {panelTab === "evidence" ? <EvidenceTab project={project} issue={issue} view={view} search={search} /> : null}
          {panelTab === "comments" ? <CommentsTab project={project} issueId={id} view={view} error={viewError} search={search} /> : null}
          {panelTab === "diff" ? <DiffTabMount key={`${project}/${id}`} project={project} id={id} reviewable={canReview} /> : null}
        </TabsContent>
        <VerdictRow status={issue.status} next={next} busy={verdictBusy} onVerdict={(status) => void setVerdict(status)} />
        <Doors project={project} issue={issue} origin={window.location.origin} />
      </div>
      <Rail project={project} issue={issue} view={view} error={viewError} canReview={canReview} />
      <ArtifactOverlays />
    </div>
  );
  lastTree.current = tree;
  return tree;
};

