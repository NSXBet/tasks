/**
 * The Inbox (`/inbox`, `/p/<key>/inbox`): Plannotator's Inbox, attached to tasks. Left, every task across
 * the machine's projects that an agent wrote on or that waits for review, grouped as Plannotator groups its
 * threads (Stopped on you, Holding up work, Waiting on you, New since you looked, then tk's Ready to review,
 * Sent, Quiet), each row with its project, task id, title, who asked, age, an unread dot and the open
 * question count. A project filter on top: all projects, or one (`/p/<key>/inbox` starts on it: choosing a
 * directory is a filter). Right, the selected task's conversation with its question cards and one Send
 * (`TaskThread`). A ready-to-review task opens in the Review screen (the task view with the review queue).
 *
 * Data: `message.inbox` and `issue.list {status: ready-to-review}` over every project (`x-tk-project: *`),
 * kept live by `/ws` (the cross-project stream invalidates `["rpc", "*"]`). Read state is this browser's.
 */
import { useNavigate, useSearch } from "@tanstack/react-router";
import { buildMessageInbox, INBOX_GROUPS, INBOX_GROUPS_CLOSED_BY_DEFAULT, skippedLine, type InboxGroupId, type InboxTaskRow } from "@tasks/surface/inbox";
import { ChevronRight, ExternalLink, GitPullRequest } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { inEditable, overlayOpen } from "@/lib/shell-keys";
import { useRpcAllQuery, useRpcQuery } from "@/lib/queries";
import { taskPath } from "@/lib/project";
import { useProjects } from "@/lib/session";
import { cn } from "@/lib/utils";
import { ageOf, useInboxSeen } from "./model";
import { Tag } from "./question-card";
import { TaskThread } from "./thread";

export const INBOX_PARAMS = { all: true, answered: true } as const;
export const REVIEW_PARAMS = { status: "ready-to-review" } as const;
const GROUPS_KEY = "tk.web.inbox.groups";

/** Groups the person has closed or opened (this browser); others take their default (Quiet closed). */
const useGroupState = () => {
  const [choices, setChoices] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem(GROUPS_KEY) ?? "{}") as Record<string, boolean>; } catch { return {}; }
  });
  const isOpen = (id: InboxGroupId): boolean => choices[id] ?? !INBOX_GROUPS_CLOSED_BY_DEFAULT.has(id);
  const toggle = (id: InboxGroupId): void => {
    const next = { ...choices, [id]: !isOpen(id) };
    setChoices(next);
    try { localStorage.setItem(GROUPS_KEY, JSON.stringify(next)); } catch { /* storage blocked */ }
  };
  return { isOpen, toggle };
};

/** The rows that wait on the person: the sidebar's Inbox count. */
export const waitingCount = (rows: readonly InboxTaskRow[]): number =>
  rows.filter((row) => row.group === "stopped" || row.group === "holding" || row.group === "waiting" || (row.unread && row.group !== "sent" && row.group !== "quiet")).length;

/** A fan-out envelope (an older `tk web` without `x-tk-project: *` answers with something else: then no rows). */
const envelope = <T,>(value: T | undefined): T | null =>
  value !== undefined && value !== null && Array.isArray((value as { workspaces?: unknown }).workspaces) ? value : null;

/** The Inbox model for the current filter, with the read markers applied (`all`: the same, unfiltered). */
export const useInbox = (filter: string | null) => {
  const messages = useRpcAllQuery("message.inbox", INBOX_PARAMS);
  const reviews = useRpcAllQuery("issue.list", REVIEW_PARAMS);
  const seen = useInboxSeen((state) => state.seen);
  const asked = envelope(messages.data);
  const waiting = envelope(reviews.data);
  const model = useMemo(() => (asked === null ? null : buildMessageInbox(asked, waiting, seen, filter)), [asked, waiting, seen, filter]);
  const all = useMemo(() => (asked === null ? null : buildMessageInbox(asked, waiting, seen, null)), [asked, waiting, seen]);
  return { messages, reviews, model, all };
};

const Row = ({ row, selected, onOpen }: { readonly row: InboxTaskRow; readonly selected: boolean; readonly onOpen: () => void }) => (
  <li>
    <button
      type="button"
      onClick={onOpen}
      className={cn("group flex w-full items-start gap-2 border-b border-border/60 px-3 py-2 text-left hover:bg-accent/60", selected && "bg-accent")}
      data-testid="inbox-row"
      data-row={row.qualifiedId}
      data-group={row.group}
      data-unread={row.unread ? "" : undefined}
      aria-current={selected ? "true" : undefined}
    >
      <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", row.unread ? "bg-primary" : "bg-transparent")} aria-label={row.unread ? "unread" : undefined} data-testid={row.unread ? "unread-dot" : undefined} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span className="rounded bg-muted px-1 font-medium text-foreground/80" title={row.project.path}>{row.shortKey}</span>
          <span className="font-mono">{row.id}</span>
          <span className="ml-auto shrink-0" title={row.at ?? undefined}>{ageOf(row.at)}</span>
        </span>
        <span className={cn("mt-0.5 block truncate text-sm", row.unread ? "font-semibold" : "font-normal")}>{row.title}</span>
        <span className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
          {row.author !== null ? <span>{row.author}</span> : <span>ready for review</span>}
          {row.openQuestions > 0 ? <span className="rounded bg-primary/10 px-1 font-medium text-primary" data-testid="open-questions">{row.openQuestions} question{row.openQuestions === 1 ? "" : "s"}</span> : null}
          {row.stopped.length > 0 ? <Tag tone="stop" title={row.stopped.map((why) => `Stopped: ${why}`).join("\n")}>Stopped</Tag> : null}
          {row.stopped.length === 0 && row.holdsUp.length > 0 ? <Tag tone="hold" title={row.holdsUp.map((what) => `Holds up: ${what}`).join("\n")}>Holds up</Tag> : null}
          {row.group === "review" ? <GitPullRequest size={12} aria-label="review" /> : null}
        </span>
      </span>
    </button>
  </li>
);

const ThreadPane = ({ row, reviewHref, onOpenReview, onUnread }: { readonly row: InboxTaskRow; readonly reviewHref: string; readonly onOpenReview: () => void; readonly onUnread: () => void }) => {
  const project = row.project.key;
  const list = useRpcQuery("message.list", { id: row.id }, { project });
  const markSeen = useInboxSeen((state) => state.markSeen);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="inbox-thread" data-row={row.qualifiedId}>
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-3">
        <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-medium" title={row.project.path}>{row.shortKey}</span>
        <a className="font-mono text-xs text-muted-foreground hover:underline" href={taskPath(project, row.id)} data-testid="task-link">{row.id}</a>
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{row.title}</h2>
        <span className="text-xs text-muted-foreground">{row.status}</span>
        {row.status === "ready-to-review" ? <Button size="sm" variant="outline" asChild><a href={reviewHref} onClick={(event) => { if (!event.metaKey && !event.ctrlKey) { event.preventDefault(); onOpenReview(); } }}><GitPullRequest size={14} />Open review</a></Button> : null}
        <Button size="sm" variant="outline" asChild><a href={taskPath(project, row.id)}><ExternalLink size={14} />Task</a></Button>
        <Button size="sm" variant="ghost" onClick={onUnread} title="Mark unread">Mark unread</Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
        {list.isError ? <p className="text-sm text-red-600" role="alert">Could not load the messages: {list.error.message}</p> : null}
        {list.data === undefined ? (list.isPending ? <p className="text-sm text-muted-foreground">Loading…</p> : null) : (
          <TaskThread project={project} task={row.id} messages={list.data.messages} onSent={() => markSeen(row.qualifiedId, new Date().toISOString())} />
        )}
      </div>
    </div>
  );
};

export const InboxPage = ({ project = null }: { readonly project?: string | null }) => {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { t?: string };
  const projects = useProjects();
  const { messages, model, all } = useInbox(project);
  const markSeen = useInboxSeen((state) => state.markSeen);
  const markUnread = useInboxSeen((state) => state.markUnread);
  const groups = useGroupState();
  const rows = model?.rows ?? [];
  const selected = rows.find((row) => row.qualifiedId === search.t) ?? null;
  const reviewRows = rows.filter((row) => row.status === "ready-to-review");
  const bundle = reviewRows.map((row) => row.qualifiedId).join(",");
  const reviewHrefOf = (row: InboxTaskRow): string => `${taskPath(row.project.key, row.id)}?review=${encodeURIComponent(bundle).replace(/%2C/g, ",").replace(/%3A/g, ":")}`;

  // Looking at a row reads it, up to its newest message (a message arriving later makes it unread again).
  const lastMarked = useRef<string | null>(null);
  useEffect(() => {
    if (selected === null) return;
    const stamp = `${selected.qualifiedId}@${selected.at ?? ""}`;
    if (lastMarked.current === stamp) return;
    lastMarked.current = stamp;
    const now = new Date().toISOString();
    markSeen(selected.qualifiedId, selected.at !== null && selected.at > now ? selected.at : now);
  }, [selected, markSeen]);

  const openReview = (row: InboxTaskRow): void => {
    markSeen(row.qualifiedId, new Date().toISOString());
    void navigate({ to: "/p/$key/tasks/$id", params: { key: row.project.key, id: row.id }, search: { review: bundle } });
  };
  const open = (row: InboxTaskRow): void => {
    if (row.group === "review" && row.threads.length === 0) { openReview(row); return; }
    void navigate({ to: project === null ? "/inbox" : "/p/$key/inbox", ...(project === null ? {} : { params: { key: project } }), search: { t: row.qualifiedId } } as never);
  };
  const setFilter = (key: string): void => {
    const keep = search.t !== undefined && (key === "" || search.t.startsWith(`${key}:`)) ? { t: search.t } : {};
    if (key === "") void navigate({ to: "/inbox", search: keep } as never);
    else void navigate({ to: "/p/$key/inbox", params: { key }, search: keep } as never);
  };

  // j / k (and the arrows) step through the visible rows; Enter opens; u marks the selected row unread.
  const visible = rows.filter((row) => groups.isOpen(row.group));
  const keys = useRef({ visible, selected, open, markUnread });
  keys.current = { visible, selected, open, markUnread };
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || overlayOpen() || inEditable(event)) return;
      const { visible: list, selected: current } = keys.current;
      const at = current === null ? -1 : list.findIndex((row) => row.qualifiedId === current.qualifiedId);
      if (event.key === "j" || event.key === "ArrowDown") { const next = list[Math.min(list.length - 1, at + 1)]; if (next !== undefined) { event.preventDefault(); keys.current.open(next); } }
      else if (event.key === "k" || event.key === "ArrowUp") { const next = list[Math.max(0, at - 1)]; if (next !== undefined && at >= 0) { event.preventDefault(); keys.current.open(next); } }
      else if (event.key === "u" && current !== null) { event.preventDefault(); keys.current.markUnread(current.qualifiedId); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const list = projects.data?.workspaces ?? [];
  const countFor = (key: string | null): number => waitingCount((all?.rows ?? []).filter((row) => key === null || row.project.key === key));
  const skipped = model === null ? null : skippedLine(model.skipped);

  return (
    <div className="flex h-[calc(100vh-49px)] min-h-0" data-testid="inbox">
      <aside className="flex w-[25rem] shrink-0 flex-col border-r border-border max-[900px]:w-full" aria-label="inbox list">
        <header className="flex items-center gap-2 border-b border-border px-3 py-2">
          <h1 className="text-base font-semibold">Inbox</h1>
          <select
            aria-label="project filter"
            className="ml-auto max-w-56 rounded-md border border-border bg-background px-2 py-1 text-xs"
            value={project ?? ""}
            onChange={(event) => setFilter(event.target.value)}
            data-testid="project-filter"
          >
            <option value="">All projects{countFor(null) > 0 ? ` (${countFor(null)})` : ""}</option>
            {project !== null && !list.some((entry) => entry.key === project) ? <option value={project}>{project}</option> : null}
            {list.map((entry) => (
              <option key={entry.key} value={entry.key} title={entry.path}>{entry.path.split("/").pop() ?? entry.key}{countFor(entry.key) > 0 ? ` (${countFor(entry.key)})` : ""}</option>
            ))}
          </select>
        </header>
        {skipped !== null ? <p className="border-b border-border px-3 py-1 text-[11px] text-muted-foreground">{skipped}</p> : null}
        <div className="min-h-0 flex-1 overflow-auto">
          {messages.isError ? <p className="p-3 text-sm text-red-600" role="alert">Could not load the Inbox: {messages.error.message}</p> : null}
          {model === null && messages.isPending ? <p className="p-3 text-sm text-muted-foreground">Loading…</p> : null}
          {model !== null && rows.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground" data-testid="inbox-empty">Nothing here. When an agent asks something with <code>tk ask</code> or writes with <code>tk say</code>, or hands a task over for review, it shows up here.</p>
          ) : null}
          {INBOX_GROUPS.map((group) => {
            const members = rows.filter((row) => row.group === group.id);
            if (members.length === 0) return null;
            const isOpen = groups.isOpen(group.id);
            const unread = members.filter((row) => row.unread).length;
            return (
              <section key={group.id} data-testid="inbox-group" data-group={group.id} aria-label={group.label}>
                <button
                  type="button"
                  className="sticky top-0 z-10 flex w-full items-center gap-1.5 border-b border-border bg-muted/90 px-3 py-1.5 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground backdrop-blur"
                  onClick={() => groups.toggle(group.id)}
                  aria-expanded={isOpen}
                >
                  <ChevronRight size={12} className={cn("transition-transform", isOpen && "rotate-90")} />
                  {group.label}
                  <span className={cn("ml-auto", !isOpen && unread > 0 && "text-foreground")}>{members.length}</span>
                </button>
                {isOpen ? <ul>{members.map((row) => <Row key={row.qualifiedId} row={row} selected={row.qualifiedId === selected?.qualifiedId} onOpen={() => open(row)} />)}</ul> : null}
              </section>
            );
          })}
        </div>
      </aside>
      <section className="flex min-w-0 flex-1 flex-col max-[900px]:hidden" aria-label="thread">
        {selected === null ? (
          <div className="m-auto max-w-sm text-center text-sm text-muted-foreground" data-testid="inbox-none">
            Pick a task on the left. Its messages and questions show here; answer them all and press Send once.
            <p className="mt-2 text-xs"><kbd className="rounded border border-border px-1">j</kbd> <kbd className="rounded border border-border px-1">k</kbd> move · <kbd className="rounded border border-border px-1">u</kbd> mark unread</p>
          </div>
        ) : (
          <ThreadPane key={selected.qualifiedId} row={selected} reviewHref={reviewHrefOf(selected)} onOpenReview={() => openReview(selected)} onUnread={() => markUnread(selected.qualifiedId)} />
        )}
      </section>
    </div>
  );
};
