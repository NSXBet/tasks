import { agentLine, reviewDoors } from "@tasks/domain/review-record";
import type { BoardIssue as Issue } from "@/lib/rpc";
import { Badge } from "@/components/ui/badge";

/** Doors (item 39): the agent line, the review TUI command and the web address (the project key, not `?ws=`, names the workspace). */
export const Doors = ({ project, issue, origin }: { readonly project: string; readonly issue: Issue; readonly origin: string }) => {
  const agent = agentLine(issue);
  const tui = reviewDoors(issue.id).tui;
  const web = `${origin.replace(/\/+$/, "")}/p/${encodeURIComponent(project)}/tasks/${encodeURIComponent(issue.id)}`;
  return (
    <div id="mDoors" className="flex flex-wrap items-center gap-2 text-xs">
      {agent !== null ? <Badge id="mAgent">{agent}</Badge> : null}
      <Badge>review TUI <b className="font-mono">{tui}</b></Badge>
      <Badge>web <a className="font-mono underline" href={web}>{web}</a></Badge>
    </div>
  );
};
