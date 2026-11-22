/**
 * Which project the page is on: the one in the address (`/p/<key>/…`), else the one `tk web` is serving
 * (its `/api/status` workspace matched against the machine registry's keys). The new app has no "active"
 * project of its own (W10); this only picks a default for addresses that name none (`/review`, `/`).
 */
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useRpcQuery } from "./queries";
import { projectFromPath } from "./project";

export interface ServerStatus { readonly workspace: string; readonly workspaces: readonly string[]; readonly pid: number }

export const useServerStatus = () =>
  useQuery<ServerStatus>({
    queryKey: ["status"],
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/status", { signal });
      if (!response.ok) throw new Error(`status ${response.status}`);
      return (await response.json()) as ServerStatus;
    },
    staleTime: 30_000,
  });

/** The machine's registered projects (key, path), most recently seen first. */
export const useProjects = () => useRpcQuery("workspaces.list", {});

/** The key of the project `tk web` serves, or null until known. */
export const useServerProject = (): string | null => {
  const status = useServerStatus();
  const projects = useProjects();
  const path = status.data?.workspace;
  if (path === undefined) return null;
  return projects.data?.workspaces.find((entry) => entry.path === path)?.key ?? null;
};

/** The project of the current address, else the server's current one; null while unknown. */
export const useCurrentProject = (): string | null => {
  const fromAddress = useRouterState({ select: (state) => projectFromPath(state.location.pathname) });
  const server = useServerProject();
  return fromAddress ?? server;
};
