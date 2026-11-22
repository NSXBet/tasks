import { createRoute, type AnyRoute } from "@tanstack/react-router";
import { DiffPage, FilePage } from "./pages";

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** The review screens' routes, added to the router's tree by `router.tsx`. */
export const reviewRoutes = (root: AnyRoute) => [
  createRoute({
    getParentRoute: () => root,
    path: "/p/$key/tasks/$id/diff",
    validateSearch: (search: Record<string, unknown>): { file?: string } => {
      const file = text(search["file"]);
      return file === undefined ? {} : { file };
    },
    component: DiffPage,
  }),
  createRoute({
    getParentRoute: () => root,
    path: "/p/$key/tasks/$id/file",
    validateSearch: (search: Record<string, unknown>): { path?: string; evidence?: string } => {
      const path = text(search["path"]);
      const evidence = text(search["evidence"]);
      return { ...(path !== undefined ? { path } : {}), ...(evidence !== undefined ? { evidence } : {}) };
    },
    component: FilePage,
  }),
];
