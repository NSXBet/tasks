import { useQueryClient } from "@tanstack/react-query";
import type { BoardIssue as Issue } from "@/lib/rpc";
import { useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { tabTriggerClass } from "@/components/ui/tabs";
import { rpc, type RpcResult } from "@/lib/rpc";
import { cn } from "@/lib/utils";
import { toast } from "@/store/toast";
import { diffHref, useArtifactViews } from "./diff-mount";
import { age } from "./format";
import { useTaskUi, type RailTab } from "./ui-store";

type TaskView = RpcResult<"review.taskview">;
export const RAIL_TABS: readonly (readonly [RailTab, string])[] = [["sessions", "SESSIONS"], ["changes", "CHANGES"], ["workspace", "WORKSPC"], ["minimap", "MINIMAP"]];

interface Props {
  readonly project: string;
  readonly issue: Issue;
  readonly view: TaskView | undefined;
  readonly error: string | null;
  readonly canReview: boolean;
}

const Empty = ({ children }: { readonly children: React.ReactNode }) => <div className="p-2 text-sm text-muted-foreground">{children}</div>;
const Note = ({ children }: { readonly children: React.ReactNode }) => <p className="mt-2 text-xs text-muted-foreground">{children}</p>;

/** Rail (items 40-45): SESSIONS / CHANGES / WORKSPC / MINIMAP; every panel stays mounted, so switching never refetches. */
export const Rail = ({ project, issue, view, error, canReview }: Props) => {
  const tab = useTaskUi((state) => state.railTab);
  const setTab = useTaskUi((state) => state.setRailTab);
  const openDiff = useArtifactViews((state) => state.openDiff);
  const refs = useRef(new Map<RailTab, HTMLButtonElement>());
  const pending = error !== null ? <Empty>{error}</Empty> : view === undefined ? <Empty>loading…</Empty> : null;
  return (
    <aside className="flex min-h-0 flex-col gap-2 border-l border-border p-2">
      <div
        role="tablist"
        aria-label="task rail"
        className="flex border-b border-border"
        onKeyDown={(event) => {
          if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
          const at = RAIL_TABS.findIndex(([key]) => key === tab);
          const next = RAIL_TABS[(at + (event.key === "ArrowRight" ? 1 : RAIL_TABS.length - 1)) % RAIL_TABS.length]![0];
          setTab(next);
          refs.current.get(next)?.focus();
        }}
      >
        {RAIL_TABS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`rtab-${key}`}
            ref={(element) => { if (element !== null) refs.current.set(key, element); }}
            aria-controls={`rpanel-${key}`}
            aria-selected={key === tab}
            tabIndex={key === tab ? 0 : -1}
            className={tabTriggerClass(key === tab, "px-2")}
            onClick={() => {
              // Clicking the already-selected CHANGES tab opens the diff.
              if (key === "changes" && tab === "changes" && canReview) openDiff(project, issue.id, null, null);
              else setTab(key);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <Panel id="sessions" tab={tab}>{pending ?? <Sessions view={view!} />}</Panel>
      <Panel id="changes" tab={tab}>{pending ?? <Changes project={project} issue={issue} view={view!} />}</Panel>
      <Panel id="workspace" tab={tab}>{pending ?? <Workspace project={project} issue={issue} view={view!} />}</Panel>
      <Panel id="minimap" tab={tab}>{pending ?? <Minimap project={project} issue={issue} view={view!} />}</Panel>
    </aside>
  );
};

const Panel = ({ id, tab, children }: { readonly id: RailTab; readonly tab: RailTab; readonly children: React.ReactNode }) => (
  <div role="tabpanel" id={`rpanel-${id}`} aria-labelledby={`rtab-${id}`} hidden={id !== tab} className="min-h-0 overflow-y-auto">
    {children}
  </div>
);

const Sessions = ({ view }: { readonly view: TaskView }) => (
  <>
    <div className="px-2 py-1 text-xs font-semibold tracking-wide text-muted-foreground">AGENT RUNS ON THE TASK</div>
    {view.sessions.length > 0 ? (
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground"><th className="px-2">STATUS</th><th className="px-2">SESSION</th><th className="px-2 text-right">UPD</th></tr>
        </thead>
        <tbody>
          {view.sessions.map((row, index) => {
            const state = String((row as { state?: unknown }).state ?? "");
            return (
              <tr key={index}>
                <td className="px-2"><Badge variant={state === "done" ? "done" : state === "running" ? "open" : "secondary"}>{state.toUpperCase()}</Badge></td>
                <td className="max-w-40 truncate px-2" title={String((row as { label?: unknown }).label ?? "")}>{String((row as { label?: unknown }).label ?? "")}</td>
                <td className="px-2 text-right text-muted-foreground">{age((row as { updatedAt?: string }).updatedAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    ) : (
      <Empty>no agent sessions recorded</Empty>
    )}
    <Note>sessions live in the rail — the center column belongs to the work</Note>
  </>
);

const STATUS_VARIANT = { A: "done", M: "open", R: "open", D: "destructive" } as const;

const Changes = ({ project, issue, view }: { readonly project: string; readonly issue: Issue; readonly view: TaskView }) => {
  const filter = useTaskUi((state) => state.changesFilter);
  const setFilter = useTaskUi((state) => state.setChangesFilter);
  const openDiff = useArtifactViews((state) => state.openDiff);
  const files = view.changes.filter((row) => row.kind === "file");
  const toReview = files.filter((row) => row.needsReview).length;
  const shown = filter === "review" ? view.changes.filter((row) => row.needsReview) : view.changes;
  return (
    <>
      <div className="flex gap-1 px-1 pb-1">
        <Button size="sm" variant={filter === "all" ? "default" : "outline"} onClick={() => setFilter("all")}>ALL ({files.length})</Button>
        <Button size="sm" variant={filter === "review" ? "default" : "outline"} onClick={() => setFilter("review")}>TO REVIEW ({toReview})</Button>
      </div>
      {shown.length === 0 ? (
        <Empty>{view.workspace.branch !== null ? "no changes against base yet" : <>no branch yet — <code>tk work {issue.id}</code></>}</Empty>
      ) : (
        shown.map((row) =>
          row.kind === "dir" ? (
            <div key={`d:${row.path}`} className="flex items-center gap-1 text-sm" style={{ paddingLeft: 4 + row.depth * 12 }}>
              <span>▸ {row.name}</span>
              {row.needsReview ? <span title="something inside still needs review">●</span> : null}
            </div>
          ) : (
            <a
              key={`f:${row.path}`}
              href={diffHref(project, issue.id, row.path)}
              title={`open the diff at ${row.path}`}
              className="flex items-center gap-2 rounded-sm text-sm hover:bg-accent"
              style={{ paddingLeft: 4 + row.depth * 12 }}
              onClick={(event) => {
                // A plain click opens the diff modal; a modifier-click keeps the link (full diff in a new tab).
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                event.preventDefault();
                openDiff(project, issue.id, row.path, null);
              }}
            >
              <span className="min-w-0 truncate font-mono">{row.name}</span>
              <Badge variant={STATUS_VARIANT[row.status as keyof typeof STATUS_VARIANT] ?? "secondary"}>{row.status ?? ""}</Badge>
              {row.needsReview ? <span title="needs review">●</span> : null}
            </a>
          ),
        )
      )}
      <Note>live from the worktree — a folder dot means something inside still needs review · click a file or the tab to open the diff</Note>
    </>
  );
};

const Workspace = ({ project, issue, view }: { readonly project: string; readonly issue: Issue; readonly view: TaskView }) => {
  const ws = view.workspace;
  const client = useQueryClient();
  const commitFor = useTaskUi((state) => state.commitFor);
  const draft = useTaskUi((state) => state.commitDraft);
  const setCommit = useTaskUi((state) => state.setCommit);
  const setDraft = useTaskUi((state) => state.setCommitDraft);
  const [busy, setBusy] = useState(false);
  const noTree = ws.worktree === null;
  const clean = ws.dirty === 0;
  const prOpen = ws.pr?.state === "open";
  const refresh = (): void => { void client.invalidateQueries({ queryKey: ["rpc", project] }); };

  const commit = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const done = await rpc("workspace.commit", { id: issue.id, message: draft }, { project });
      setCommit(null);
      toast(`✓ committed ${String(done.sha ?? "").slice(0, 7)} on ${issue.id}`);
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "commit failed", true);
    }
    setBusy(false);
    refresh();
  };
  const openPr = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const done = (await rpc("workspace.pr", { id: issue.id }, { project })) as { pr: { number: number; state: string; url: string } };
      toast(`✓ PR #${done.pr.number} ${done.pr.state} — ${done.pr.url}`);
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "open pr failed", true);
    }
    setBusy(false);
    refresh();
  };

  const row = (key: string, value: React.ReactNode, title?: string) => (
    <div className="flex items-baseline gap-3 px-2 py-0.5 text-sm">
      <span className="w-16 shrink-0 text-xs text-muted-foreground">{key}</span>
      <span className="min-w-0 truncate font-mono" title={title}>{value}</span>
    </div>
  );
  const commitTitle = noTree ? `no worktree — run tk work ${issue.id}` : clean ? "nothing to commit — the worktree is clean" : "commit tracked + staged changes in the task worktree (never pushed)";
  return (
    <>
      {row("branch", ws.branch !== null ? `${ws.branch}${ws.base !== null ? ` → ${ws.base.slice(0, 7)}` : ""}` : "—", ws.branch ?? "")}
      {row("worktree", ws.worktree !== null ? (ws.worktreeLabel ?? ws.worktree) : "—", ws.worktree ?? "")}
      {row("host", ws.host || "—", ws.host)}
      <div className="flex items-baseline gap-3 px-2 py-0.5 text-sm">
        <span className="w-16 shrink-0 text-xs text-muted-foreground">state</span>
        {typeof ws.dirty === "number" ? <Badge variant={ws.dirty > 0 ? "open" : "done"}>{ws.dirty > 0 ? `${ws.dirty} dirty` : "clean"}</Badge> : <span>—</span>}
      </div>
      {ws.pr !== null && /^https?:\/\//.test(ws.pr.url) ? (
        <div className="flex items-baseline gap-3 px-2 py-0.5 text-sm">
          <span className="w-16 shrink-0 text-xs text-muted-foreground">pr</span>
          <a className="font-mono underline" href={ws.pr.url} target="_blank" rel="noopener noreferrer" title={ws.pr.url}>PR #{ws.pr.number} · {ws.pr.state}</a>
        </div>
      ) : null}
      <div className="flex gap-2 px-2 py-2">
        <Button size="sm" variant="outline" title={commitTitle} disabled={noTree || clean || busy} onClick={() => setCommit(issue.id, draft)}>commit</Button>
        <Button size="sm" title={ws.branch !== null ? `tk pr create ${issue.id} — push the branch, then create / adopt / refresh the PR` : `no branch — run tk work ${issue.id}`} disabled={ws.branch === null || busy} onClick={() => void openPr()}>
          {prOpen ? "refresh pr" : "open pr"}
        </Button>
      </div>
      {commitFor === issue.id && !noTree ? (
        <div className="flex flex-col gap-2 px-2">
          <Input
            id="wsCommitMsg"
            autoFocus
            maxLength={4000}
            autoComplete="off"
            placeholder="commit message (tracked + staged · never pushed)"
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              // stopPropagation: Enter submits and Esc cancels here; neither may reach a page-level handler.
              if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); void commit(); }
              else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setCommit(null); }
            }}
          />
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => void commit()}>commit</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setCommit(null)}>cancel</Button>
          </div>
        </div>
      ) : null}
      <Note>the worktree contract made visible — the task owns it, the rail reports it; the center chips carry the same worktree on narrow views</Note>
      <Note>commit = git commit -a in the task worktree (tracked + staged, never untracked, never pushed) · open pr = tk pr create {issue.id}</Note>
    </>
  );
};

const Minimap = ({ project, issue, view }: { readonly project: string; readonly issue: Issue; readonly view: TaskView }) => {
  const openDiff = useArtifactViews((state) => state.openDiff);
  return (
    <>
      {view.minimap.length > 0 ? (
        <div className="flex h-40 items-end gap-0.5 px-2">
          {view.minimap.map((bar, index) => (
            <a
              key={index}
              href={diffHref(project, issue.id, bar.path)}
              data-testid="minimap-bar"
              data-hunk={bar.hunkIndex}
              title={`${bar.path} hunk ${bar.hunkIndex + 1}`}
              className={cn("w-2 shrink-0 rounded-sm", bar.tone === "del" ? "bg-red-500/40" : "bg-emerald-500/40")}
              style={{ height: `${Math.max(8, Math.min(100, bar.size * 100)).toFixed(1)}%` }}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                event.preventDefault();
                openDiff(project, issue.id, bar.path, bar.hunkIndex);
              }}
            />
          ))}
        </div>
      ) : (
        <Empty>no hunks yet</Empty>
      )}
      <Note>the diff at a glance — red/green bars per hunk; click jumps into the diff</Note>
    </>
  );
};
