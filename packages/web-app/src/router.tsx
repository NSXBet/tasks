import { Link, Outlet, createRootRoute, createRoute, createRouter, type RouterHistory } from "@tanstack/react-router";
import { Shell } from "@/components/shell";
import { TaskPage } from "@/features/task/task-page";
import { validateTaskSearch } from "@/features/task/search";
import { ProjectPage, WelcomePage } from "@/routes/pages";
import { InboxPage } from "@/features/inbox/inbox-page";
import { BoardPage } from "@/features/views/board-page";
import { GraphPage } from "@/features/views/graph-page";
import { InsightsPage } from "@/features/views/insights-page";
import { ListPage } from "@/features/views/list-page";
import { ReviewRedirect } from "@/review/review-redirect";
import { reviewRoutes } from "@/review/routes";

const rootRoute = createRootRoute({
  // `?task=<id>` opens the task modal over whatever page this is (inventory 2.8).
  validateSearch: (search: Record<string, unknown>): { task?: string } =>
    typeof search["task"] === "string" && search["task"] !== "" ? { task: search["task"] } : {},
  component: () => (
    <Shell>
      <Outlet />
    </Shell>
  ),
  notFoundComponent: () => (
    <p className="p-6 text-sm text-muted-foreground">
      No such page. <Link to="/" className="underline">Back to the shell</Link>.
    </p>
  ),
});

const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: WelcomePage });
const reviewSearch = (search: Record<string, unknown>): { review?: string } =>
  typeof search["review"] === "string" && search["review"] !== "" ? { review: search["review"] } : {};
const ProjectReview = () => <ReviewRedirect projectKey={reviewKeyRoute.useParams().key} />;
const reviewRoute = createRoute({ getParentRoute: () => rootRoute, path: "/review", validateSearch: reviewSearch, component: () => <ReviewRedirect /> });
const reviewKeyRoute = createRoute({ getParentRoute: () => rootRoute, path: "/p/$key/review", validateSearch: reviewSearch, component: ProjectReview });
// The Inbox: `/inbox` lists every project, `/p/<key>/inbox` starts filtered on one; `?t=<key>:<id>` is the open row.
const inboxSearch = (search: Record<string, unknown>): { t?: string } =>
  typeof search["t"] === "string" && search["t"] !== "" ? { t: search["t"] } : {};
const inboxRoute = createRoute({ getParentRoute: () => rootRoute, path: "/inbox", validateSearch: inboxSearch, component: () => <InboxPage /> });
const ProjectInbox = () => <InboxPage key={inboxKeyRoute.useParams().key} project={inboxKeyRoute.useParams().key} />;
const inboxKeyRoute = createRoute({ getParentRoute: () => rootRoute, path: "/p/$key/inbox", validateSearch: inboxSearch, component: ProjectInbox });
const projectRoute = createRoute({ getParentRoute: () => rootRoute, path: "/p/$key", component: ProjectPage });
const ListRoute = () => <ListPage project={listRoute.useParams().key} />;
const BoardRoute = () => <BoardPage project={boardRoute.useParams().key} />;
const GraphRoute = () => <GraphPage project={graphRoute.useParams().key} />;
const InsightsRoute = () => <InsightsPage project={insightsRoute.useParams().key} />;
const listRoute = createRoute({ getParentRoute: () => rootRoute, path: "/p/$key/list", component: ListRoute });
const boardRoute = createRoute({ getParentRoute: () => rootRoute, path: "/p/$key/board", component: BoardRoute });
const graphRoute = createRoute({ getParentRoute: () => rootRoute, path: "/p/$key/graph", component: GraphRoute });
const insightsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/p/$key/insights", component: InsightsRoute });
const taskRoute = createRoute({ getParentRoute: () => rootRoute, path: "/p/$key/tasks/$id", component: TaskPage, validateSearch: validateTaskSearch });

export const routeTree = rootRoute.addChildren([indexRoute, reviewRoute, inboxRoute, inboxKeyRoute, reviewKeyRoute, projectRoute, listRoute, boardRoute, graphRoute, insightsRoute, taskRoute, ...reviewRoutes(rootRoute)]);

export const createAppRouter = (history?: RouterHistory) =>
  createRouter({ routeTree, ...(history !== undefined ? { history } : {}) });

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
