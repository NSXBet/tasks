/**
 * Command palette (inventory 2.1 items 3-4): `:` or Ctrl/Cmd+K, arrows, Enter. Rows: the views, the sidebar, new issue, search, and
 * for the task the page is on `open task`, `review` (reviewable and not ready-to-review), `open diff`
 * (ready-to-review), `start`, `send to review`, `reopen`, `close`, `claim`.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { reviewable } from "@/features/task/format";
import { useRpcQuery } from "@/lib/queries";
import { currentBundle } from "@/lib/project";
import { rpc } from "@/lib/rpc";
import { toast } from "@/store/toast";
import { useViews } from "@/store/views";
import { useUi } from "@/store/ui";

export interface Command { readonly glyph: string; readonly label: string; readonly group: string; readonly run: () => void }

export const PaletteHost = ({ goView }: { readonly goView: (digit: number) => void }) => {
  const open = useUi((state) => state.paletteOpen);
  const setOpen = useUi((state) => state.setPalette);
  const selected = useUi((state) => state.selected);
  const collapsed = useUi((state) => state.sidebarCollapsed);
  const toggleSidebar = useUi((state) => state.toggleSidebar);
  const openNew = useViews((state) => state.openNew);
  const navigate = useNavigate();
  const client = useQueryClient();
  const board = useRpcQuery("board.get", {}, { project: selected?.project ?? undefined, enabled: open && selected !== null });
  const [needle, setNeedle] = useState("");
  const [cursor, setCursor] = useState(0);
  useEffect(() => { if (open) { setNeedle(""); setCursor(0); } }, [open]);

  const commands = useMemo((): readonly Command[] => {
    const issue = selected === null ? undefined : board.data?.issues.find((candidate) => candidate.id === selected.id);
    const move = (id: string, status: string): void => {
      void rpc("issue.update", { id, status }, { project: selected!.project })
        .then(() => { toast(`${id} → ${status}`); return client.invalidateQueries({ queryKey: ["rpc"] }); })
        .catch((cause: unknown) => toast(cause instanceof Error ? cause.message : "update failed", true));
    };
    const view = (label: string, glyph: string, digit: number): Command => ({ glyph, label: `go to ${label}`, group: "view", run: () => goView(digit) });
    const rows: Command[] = [
      view("List", "≡", 1), view("Board", "▦", 2), view("Graph", "⟐", 3), view("Insights", "◎", 4), view("Review", "±", 5), view("Inbox", "✉", 6),
      { glyph: "☰", label: `${collapsed ? "show" : "hide"} sidebar`, group: "view", run: toggleSidebar },
      { glyph: "+", label: "new issue", group: "global", run: () => openNew() },
      { glyph: "/", label: "search issues", group: "global", run: () => setTimeout(() => document.getElementById("searchInput")?.focus(), 0) },
    ];
    if (issue !== undefined && selected !== null) {
      const { project: key } = selected;
      const rtr = issue.status === "ready-to-review";
      const search = { review: currentBundle() };
      rows.push(
        { glyph: "❐", label: `open task ${issue.id}`, group: "task", run: () => void navigate({ to: "/p/$key/tasks/$id", params: { key, id: issue.id }, search }) },
        ...(reviewable(issue) && !rtr ? [{ glyph: "±", label: `review ${issue.id}`, group: "task", run: () => void navigate({ to: "/p/$key/tasks/$id/diff", params: { key, id: issue.id }, search }) }] : []),
        rtr
          ? { glyph: "◧", label: `open diff ${issue.id}`, group: "task", run: () => void navigate({ to: "/p/$key/tasks/$id/diff", params: { key, id: issue.id }, search }) }
          : { glyph: "⚡", label: `start ${issue.id}`, group: "status", run: () => move(issue.id, "in_progress") },
        { glyph: "👀", label: `send ${issue.id} to review`, group: "status", run: () => move(issue.id, "ready-to-review") },
        { glyph: "☑", label: `reopen ${issue.id}`, group: "status", run: () => move(issue.id, "open") },
        { glyph: "✓", label: `close ${issue.id}`, group: "status", run: () => move(issue.id, "closed") },
        {
          glyph: "👤", label: `claim ${issue.id}`, group: "task",
          run: () => void rpc("issue.claim", { id: issue.id }, { project: key }).then(() => client.invalidateQueries({ queryKey: ["rpc"] })).catch((cause: unknown) => toast(cause instanceof Error ? cause.message : "claim failed", true)),
        },
      );
    }
    return rows;
  }, [selected, board.data, collapsed, goView, navigate, client, toggleSidebar, openNew]);

  const shown = commands.filter((command) => `${command.label} ${command.group}`.toLowerCase().includes(needle.trim().toLowerCase()));
  const at = Math.min(cursor, Math.max(0, shown.length - 1));
  const run = (command: Command | undefined): void => { setOpen(false); command?.run(); };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="top-[20vh] h-auto max-h-[60vh] w-[min(560px,94vw)] translate-y-0" aria-describedby={undefined} data-testid="palette">
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <DialogDescription className="sr-only">Type to filter, arrows to move, Enter to run.</DialogDescription>
        <input
          autoFocus
          aria-label="command"
          placeholder="Type a command…"
          className="border-b border-border bg-transparent px-3 py-3 text-sm outline-none"
          value={needle}
          onChange={(e) => { setNeedle(e.target.value); setCursor(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setCursor(Math.min(shown.length - 1, at + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setCursor(Math.max(0, at - 1)); }
            else if (e.key === "Enter") { e.preventDefault(); run(shown[at]); }
          }}
        />
        <div className="flex flex-col overflow-auto py-1" role="listbox">
          {shown.length === 0 ? <div className="px-3 py-4 text-sm text-muted-foreground">no matching commands</div> : null}
          {shown.map((command, index) => (
            <button
              key={`${command.group}${command.label}`}
              role="option"
              aria-selected={index === at}
              className={`flex items-center gap-3 px-3 py-2 text-left text-sm ${index === at ? "bg-accent text-accent-foreground" : ""}`}
              onMouseEnter={() => setCursor(index)}
              onClick={() => run(command)}
            >
              <span className="w-5 text-center">{command.glyph}</span>{command.label}<span className="ml-auto text-xs text-muted-foreground">{command.group}</span>
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
};
