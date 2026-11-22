import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { projectFromPath, taskPath } from "../src/lib/project";
import { createAppRouter } from "../src/router";

const mount = async (path: string) => {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  return router;
};

describe("project key in the address", () => {
  it("round-trips /p/<key>/tasks/<id>", () => {
    expect(taskPath("tasks-a1b2c3", "tk-1")).toBe("/p/tasks-a1b2c3/tasks/tk-1");
    expect(projectFromPath("/p/tasks-a1b2c3/tasks/tk-1")).toBe("tasks-a1b2c3");
    expect(projectFromPath("/review")).toBeNull();
    expect(projectFromPath("/legacy/list")).toBeNull();
  });

  it("the task page asks the server for its board and review view, naming the project from the address", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const method = (JSON.parse(String(init.body)) as { method: string }).method;
      const value = method === "board.get" ? { issues: [{ id: "tk-1", title: "Change bg to blue", description: "", status: "open", branch: null, metadata: {}, attachments: [] }] } : { evidence: [], changes: [], minimap: [], sessions: [], comments: { counts: {}, rows: [] }, workspace: { branch: null, base: null, worktree: null, worktreeLabel: null, host: "h", dirty: null, pr: null } };
      return new Response(JSON.stringify({ v: 2, ok: true, value }));
    });
    vi.stubGlobal("fetch", fetchMock);
    await mount("/p/tasks-a1b2c3/tasks/tk-1");
    expect(await screen.findByRole("heading", { name: "Change bg to blue" })).toBeInTheDocument();
    for (const call of (fetchMock.mock.calls as unknown as [string, RequestInit][]).filter(([url, init]) => url === "/api/rpc" && ["board.get", "review.taskview"].includes((JSON.parse(String(init.body)) as { method: string }).method))) {
      expect((call[1].headers as Record<string, string>)["x-tk-project"]).toBe("tasks-a1b2c3");
    }
    vi.unstubAllGlobals();
  });

  it("shell: Inbox is a route; Review, List, Board, Graph, Insights are links (the project is not known yet: the server redirects them)", async () => {
    await mount("/");
    expect(screen.getByRole("link", { name: "Inbox" })).toHaveAttribute("href", "/inbox");
    expect(screen.getByRole("link", { name: "Review" })).toHaveAttribute("href", "/review");
    for (const view of ["List", "Board", "Graph", "Insights"]) {
      expect(screen.getByRole("link", { name: new RegExp(`^${view}`) })).toHaveAttribute("href", `/${view.toLowerCase()}`);
    }
  });
});
