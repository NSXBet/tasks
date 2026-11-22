import { Link } from "@tanstack/react-router";
import { currentBundle } from "@/lib/project";

/**
 * `tasks › <id> › <leaf>`: the way back from every full-page review screen. Real links, so a modifier
 * click opens a tab. `tasks` is the list (still on the legacy page until it moves over, W17).
 */
export const Crumbs = ({ project, issueId, leaf }: { readonly project: string; readonly issueId: string; readonly leaf: string }) => (
  <nav className="inline-flex items-center gap-1.5 text-xs" aria-label="breadcrumb">
    <a href="/legacy/list" className="text-muted-foreground hover:text-foreground hover:underline">tasks</a>
    <span className="text-muted-foreground">›</span>
    <Link to="/p/$key/tasks/$id" params={{ key: project, id: issueId }} search={{ review: currentBundle() }} className="font-mono text-muted-foreground hover:text-foreground hover:underline">{issueId}</Link>
    <span className="text-muted-foreground">›</span>
    <span className="font-medium" aria-current="page">{leaf}</span>
  </nav>
);
