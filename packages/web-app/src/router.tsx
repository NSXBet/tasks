import { Link, Outlet, createRootRoute, createRoute, createRouter, type RouterHistory } from "@tanstack/react-router";
import { Shell } from "@/components/shell";
import { InboxPage, ProjectPage, ReviewPage, TaskPage, WelcomePage } from "@/routes/pages";

const rootRoute = createRootRoute({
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
const reviewRoute = createRoute({ getParentRoute: () => rootRoute, path: "/review", component: ReviewPage });
const inboxRoute = createRoute({ getParentRoute: () => rootRoute, path: "/inbox", component: InboxPage });
const projectRoute = createRoute({ getParentRoute: () => rootRoute, path: "/p/$key", component: ProjectPage });
const taskRoute = createRoute({ getParentRoute: () => rootRoute, path: "/p/$key/tasks/$id", component: TaskPage });

export const routeTree = rootRoute.addChildren([indexRoute, reviewRoute, inboxRoute, projectRoute, taskRoute]);

export const createAppRouter = (history?: RouterHistory) =>
  createRouter({ routeTree, ...(history !== undefined ? { history } : {}) });

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
