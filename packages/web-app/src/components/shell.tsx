import { Link } from "@tanstack/react-router";
import { Inbox, LayoutList, Columns3, Network, BarChart3, GitPullRequest } from "lucide-react";
import type { ReactNode } from "react";
import { useUi } from "@/store/ui";

const item = "flex items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground";

/**
 * The shell: a left bar and the routed page. Inbox and Review are this app's
 * (placeholders until their screens land); List, Board, Graph and Insights
 * still live on the legacy page and link there (W17).
 */
export const Shell = ({ children }: { readonly children: ReactNode }) => {
  const connection = useUi((state) => state.connection);
  return (
    <div className="flex min-h-screen">
      <nav aria-label="tk web" className="flex w-52 shrink-0 flex-col gap-1 border-r border-border bg-muted p-3">
        <Link to="/" className="mb-3 px-3 text-sm font-semibold">tk web</Link>
        <Link to="/inbox" className={item} activeProps={{ className: `${item} bg-accent text-accent-foreground` }}><Inbox size={16} />Inbox</Link>
        <Link to="/review" className={item} activeProps={{ className: `${item} bg-accent text-accent-foreground` }}><GitPullRequest size={16} />Review</Link>
        <div className="my-2 border-t border-border" />
        <a className={item} href="/legacy/list"><LayoutList size={16} />List</a>
        <a className={item} href="/legacy/board"><Columns3 size={16} />Board</a>
        <a className={item} href="/legacy/graph"><Network size={16} />Graph</a>
        <a className={item} href="/legacy/insights"><BarChart3 size={16} />Insights</a>
        <p className="mt-auto px-3 text-xs text-muted-foreground" data-testid="connection">live: {connection}</p>
      </nav>
      <main className="min-w-0 flex-1">{children}</main>
    </div>
  );
};
