import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { rpc } from "@/lib/rpc";
import { useCurrentProject } from "@/lib/session";
import { toast } from "@/store/toast";
import { useUi } from "@/store/ui";
import { useViews } from "@/store/views";

const select = "h-9 rounded-md border border-border bg-background px-2 text-sm";
const STATUS_CHOICES: readonly (readonly [string, string])[] = [["open", "Open"], ["in_progress", "In progress"], ["ready-to-review", "Review"]];
const PRIORITIES = ["P0 — urgent", "P1 — high", "P2 — normal", "P3 — low"];

/** The new-issue dialog (`n`, the header button, a board column's `+`): title, status, priority; creates, sets a non-open status, selects the new issue. */
export const NewIssueDialog = () => {
  const preset = useViews((state) => state.newIssue);
  const close = useViews((state) => state.closeNew);
  const project = useCurrentProject();
  const client = useQueryClient();
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState("open");
  const [priority, setPriority] = useState(2);
  useEffect(() => {
    if (preset === null) return;
    setTitle("");
    setPriority(2);
    setStatus(STATUS_CHOICES.some(([value]) => value === preset.status) ? preset.status : "open");
  }, [preset]);
  const create = async (): Promise<void> => {
    const text = title.trim();
    if (text === "" || project === null) return;
    try {
      const created = await rpc("issue.create", { title: text, priority }, { project });
      const id = (created as { id: string }).id;
      if (status !== "open") await rpc("issue.update", { id, status }, { project });
      close();
      useUi.getState().select(project, id);
      await client.invalidateQueries({ queryKey: ["rpc", project] });
      toast(`created ${id}`);
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "request failed", true);
    }
  };
  return (
    <Dialog open={preset !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="h-auto w-[min(440px,94vw)] gap-3 p-4" aria-describedby={undefined} data-testid="new-issue">
        <DialogTitle className="text-sm font-semibold">new issue</DialogTitle>
        <DialogDescription className="sr-only">Create an issue with a title, a status and a priority.</DialogDescription>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">title
          <Input autoFocus aria-label="title" placeholder="What needs doing?" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void create(); }} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">status
          <select aria-label="status" className={select} value={status} onChange={(e) => setStatus(e.target.value)}>{STATUS_CHOICES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">priority
          <select aria-label="priority" className={select} value={priority} onChange={(e) => setPriority(Number(e.target.value))}>{PRIORITIES.map((label, ix) => <option key={label} value={ix}>{label}</option>)}</select>
        </label>
        <div><Button onClick={() => void create()}>Create issue</Button></div>
      </DialogContent>
    </Dialog>
  );
};
