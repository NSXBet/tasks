import { Link, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { BarChart3, Columns3, Inbox, LayoutList, Menu, Network, GitPullRequest, Power, Command as CommandIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { PaletteHost } from "@/components/palette";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NewIssueDialog } from "@/features/views/new-issue";
import { sideCounts } from "@/features/views/model";
import { useViews } from "@/store/views";
import { Toaster } from "@/components/ui/toaster";
import { reviewable } from "@/features/task/format";
import { TaskModalHost } from "@/features/modal/task-modal";
import { useRpcQuery } from "@/lib/queries";
import { reviewPath } from "@/lib/project";
import { useCurrentProject, useProjects, useServerStatus } from "@/lib/session";
import { useShellKeys } from "@/lib/shell-keys";
import { useInbox, waitingCount } from "@/features/inbox/inbox-page";
import { useUi } from "@/store/ui";

const item = "flex items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground";
const VIEWS = ["list", "board", "graph", "insights"] as const;

/** `⏻ stop` (inventory 2.1 item 6): two clicks within 4 s, then `POST /api/stop` and the stopped overlay. */
const StopButton = () => {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const setStopped = useUi((state) => state.setStopped);
  useEffect(() => () => clearTimeout(timer.current), []);
  const click = (): void => {
    if (!armed) {
      setArmed(true);
      timer.current = setTimeout(() => setArmed(false), 4000);
      return;
    }
    clearTimeout(timer.current);
    setArmed(false);
    // The connection dies with the process: the answer does not matter.
    void fetch("/api/stop", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => undefined).finally(() => setStopped(true));
  };
  return (
    <Button size="sm" variant="outline" onClick={click} title="Stop the tk web server" id="stopBtn"><Power size={14} />{armed ? "sure?" : "stop"}</Button>
  );
};

/** The workspace picker, as projects (W10): the machine's registered projects; choosing one opens its review. */
const ProjectPicker = ({ current }: { readonly current: string | null }) => {
  const projects = useProjects();
  const navigate = useNavigate();
  const list = projects.data?.workspaces ?? [];
  return (
    <select
      aria-label="project"
      title="Project"
      className="max-w-48 rounded-md border border-border bg-background px-2 py-1 text-xs"
      value={current ?? ""}
      onChange={(e) => { if (e.target.value !== "") void navigate({ to: "/p/$key/review", params: { key: e.target.value } }); }}
    >
      {current === null || !list.some((entry) => entry.key === current) ? <option value={current ?? ""}>{current ?? "—"}</option> : null}
      {list.map((entry) => <option key={entry.key} value={entry.key} title={entry.path}>{entry.path.split("/").pop() ?? entry.key}</option>)}
    </select>
  );
};

/**
 * The shell: a top bar (search box, new issue, commands, stop), a left bar and the routed page. Inbox, Review,
 * List, Board, Graph and Insights are this app's. The shell carries the keys (`1`..`6`, `:`, `\`, `n`, `/`),
 * the palette, the task modal (`?task=`), the new-issue dialog, the project picker, toasts and the actor.
 */
export const Shell = ({ children }: { readonly children: ReactNode }) => {
  const connection = useUi((state) => state.connection);
  const collapsed = useUi((state) => state.sidebarCollapsed);
  const toggleSidebar = useUi((state) => state.toggleSidebar);
  const setPalette = useUi((state) => state.setPalette);
  const stopped = useUi((state) => state.stopped);
  const router = useRouter();
  const project = useCurrentProject();
  useServerStatus();
  const board = useRpcQuery("board.get", {}, { project: project ?? undefined, enabled: project !== null });
  const reviewCount = (board.data?.issues ?? []).filter((issue) => reviewable(issue)).length;
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const reviewHref = reviewPath(project);

  const query = useViews((state) => state.query);
  const setQuery = useViews((state) => state.setQuery);
  const openNew = useViews((state) => state.openNew);
  const counts = sideCounts(board.data?.issues ?? [], reviewCount);
  const viewHref = (view: (typeof VIEWS)[number]): string => (project === null ? `/${view}` : `/p/${encodeURIComponent(project)}/${view}`);

  const goView = useCallback((digit: number): void => {
    if (digit >= 1 && digit <= 4) {
      // Without a known project the server's redirect table picks the served one.
      if (project === null) location.assign(`/${VIEWS[digit - 1]!}`);
      else router.history.push(`/p/${encodeURIComponent(project)}/${VIEWS[digit - 1]!}`);
      return;
    }
    router.history.push(digit === 5 ? reviewPath(project) : "/inbox");
  }, [router, project]);
  useShellKeys({ palette: () => setPalette(true), sidebar: toggleSidebar, view: goView, newIssue: () => openNew(), search: () => document.getElementById("searchInput")?.focus() });
  const viewClick = (view: (typeof VIEWS)[number]) => (event: MouseEvent<HTMLAnchorElement>): void => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0 || project === null) return;
    event.preventDefault();
    router.history.push(viewHref(view));
  };

  const reviewClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    router.history.push(reviewHref);
  };
  const closeDrawer = (): void => {
    if (typeof matchMedia === "function" && matchMedia("(max-width: 900px)").matches && !collapsed) useUi.setState({ sidebarCollapsed: true });
  };
  // Page title `tk web · <view>` (the legacy page's names).
  const listed = /\/(list|board|graph|insights)\/?$/.exec(pathname)?.[1];
  const view = listed !== undefined ? listed : /\/inbox\/?$/.test(pathname) ? "inbox" : /\/file\/?$/.test(pathname) ? "file" : /\/(?:review|diff)\/?$/.test(pathname) ? "review" : /\/tasks\/[^/]+\/?$/.test(pathname) ? "task" : "home";
  useEffect(() => { document.title = `tk web · ${view}`; }, [view]);
  const inboxing = /\/inbox\/?$/.test(pathname);
  const inbox = useInbox(null);
  const inboxCount = inbox.all === null ? 0 : waitingCount(inbox.all.rows);
  const inboxClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    router.history.push("/inbox");
  };
  const reviewing = /\/review\/?$/.test(pathname) || /\/diff\/?$/.test(pathname) || /\/file\/?$/.test(pathname);

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center gap-3 border-b border-border px-3 py-2">
        <Button size="sm" variant="ghost" aria-label="toggle sidebar" title="toggle sidebar (\ or ⌘B)" onClick={toggleSidebar}><Menu size={16} /></Button>
        <Link to="/" className="text-sm font-semibold">tk·web</Link>
        <ProjectPicker current={project} />
        <div className="relative ml-2 max-w-sm flex-1">
          <Input id="searchInput" aria-label="search issues" placeholder="Search issues…" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") (e.target as HTMLElement).blur(); }} className="h-8 pr-8" />
          <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-border px-1 text-[10px] text-muted-foreground">/</kbd>
        </div>
        <span className="ml-auto text-xs text-muted-foreground" data-testid="connection" title="live · event stream">live: {connection}</span>
        <Button size="sm" variant="outline" onClick={() => setPalette(true)} title="Command palette (Ctrl+K or :)"><CommandIcon size={14} />commands</Button>
        <Button size="sm" onClick={() => openNew()} title="New issue (n)" id="newBtn">＋ New issue <kbd className="text-[10px] opacity-70">n</kbd></Button>
        <StopButton />
      </header>
      <div className="flex min-h-0 flex-1">
        {collapsed ? null : (
          <nav aria-label="tk web" className="flex w-52 shrink-0 flex-col gap-1 border-r border-border bg-muted p-3 max-[900px]:fixed max-[900px]:inset-y-0 max-[900px]:left-0 max-[900px]:z-40 max-[900px]:shadow-xl">
            <a className={`${item}${inboxing ? " bg-accent text-accent-foreground" : ""}`} href="/inbox" onClick={inboxClick} data-view="inbox"><Inbox size={16} />Inbox<span className="ml-auto text-xs" data-testid="inbox-count">{inboxCount > 0 ? inboxCount : ""}</span></a>
            <a className={`${item}${reviewing ? " bg-accent text-accent-foreground" : ""}`} href={reviewHref} onClick={reviewClick} data-view="review"><GitPullRequest size={16} />Review<span className="ml-auto text-xs" data-testid="review-count">{reviewCount > 0 ? reviewCount : ""}</span></a>
            <div className="my-2 border-t border-border" />
            {([["list", LayoutList, "List", counts.list], ["board", Columns3, "Board", counts.board], ["graph", Network, "Graph", counts.graph], ["insights", BarChart3, "Insights", null]] as const).map(([view, Icon, label, count]) => (
              <a key={view} className={`${item}${listed === view ? " bg-accent text-accent-foreground" : ""}`} href={viewHref(view)} onClick={viewClick(view)} data-view={view}><Icon size={16} />{label}<span className="ml-auto text-xs" data-testid={`count-${view}`}>{count ?? ""}</span></a>
            ))}
            <p className="mt-auto px-3 text-xs text-muted-foreground" data-testid="actor">actor <b>{board.data?.actor ?? "—"}</b></p>
          </nav>
        )}
        <main className="min-w-0 flex-1" onClick={closeDrawer}>{children}</main>
      </div>
      <PaletteHost goView={goView} />
      <TaskModalHost />
      <NewIssueDialog />
      <Toaster />
      {stopped ? (
        <div className="fixed inset-0 z-[300] flex flex-col items-center justify-center gap-3 bg-background/95 text-sm" role="alert" data-testid="stopped">
          <p>tk web has stopped. Start it again with <code>tk web</code>.</p>
          <Button onClick={() => location.reload()}>reload</Button>
        </div>
      ) : null}
    </div>
  );
};
