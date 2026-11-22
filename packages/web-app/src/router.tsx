import { Link, Outlet, createRootRoute, createRoute, createRouter, type RouterHistory } from "@tanstack/react-router";
import { Shell } from "@/components/shell";
import { TaskPage } from "@/features/task/task-page";
import { validateTaskSearch } from "@/features/task/search";
import { InboxPage, ProjectPage, WelcomePage } from "@/routes/pages";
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
const inboxRoute = createRoute({ getParentRoute: () => rootRoute, path: "/inbox", component: InboxPage });
const projectRoute = createRoute({ getParentRoute: () => rootRoute, path: "/p/$key", component: ProjectPage });
const taskRoute = createRoute({ getParentRoute: () => rootRoute, path: "/p/$key/tasks/$id", component: TaskPage, validateSearch: validateTaskSearch });

export const routeTree = rootRoute.addChildren([indexRoute, reviewRoute, inboxRoute, reviewKeyRoute, projectRoute, taskRoute, ...reviewRoutes(rootRoute)]);

export const createAppRouter = (history?: RouterHistory) =>
  createRouter({ routeTree, ...(history !== undefined ? { history } : {}) });

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
