import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import type { BoardIssue as Issue } from "@/lib/rpc";
import { useTaskModal } from "@/features/modal/task-modal";
import { useOpenSelectedKey } from "./keys";
import { P_COLOR, STATUS_COLOR, STATUS_NAME } from "./model";
import { FilterBar } from "./filterbar";

export const StatusChip = ({ issue }: { readonly issue: Pick<Issue, "status"> }) => {
  const color = STATUS_COLOR[issue.status] ?? "#a3a3a3";
  return (
    <Badge variant="outline" className="rounded-full" style={{ color, borderColor: color }} data-testid="statchip">
      <span className="inline-block size-[7px] rounded-full" style={{ background: color }} />{STATUS_NAME[issue.status] ?? issue.status}
    </Badge>
  );
};

export const PriorityChip = ({ issue }: { readonly issue: Pick<Issue, "priority"> }) => {
  const color = P_COLOR[issue.priority] ?? P_COLOR[3];
  return <Badge variant="outline" className="font-mono" style={{ color, borderColor: color }}>P{issue.priority}</Badge>;
};

/** The frame of List, Board and Insights: the filter bar over the screen. `filters` is false for Graph. */
export const ViewFrame = ({ project, filters, children }: { readonly project: string; readonly filters: boolean; readonly children: ReactNode }) => {
  const modal = useTaskModal();
  useOpenSelectedKey(project, modal.open);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {filters ? <FilterBar project={project} /> : null}
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </div>
  );
};

export const Empty = ({ children }: { readonly children: ReactNode }) => <div className="p-6 text-sm text-muted-foreground" role="status">{children}</div>;
