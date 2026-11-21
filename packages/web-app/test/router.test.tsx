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

  it("the task page asks the server for its title, naming the project from the address", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ v: 2, ok: true, value: { id: "tk-1", title: "Change bg to blue" } })));
    vi.stubGlobal("fetch", fetchMock);
    await mount("/p/tasks-a1b2c3/tasks/tk-1");
    expect(await screen.findByRole("heading", { name: "Change bg to blue" })).toBeInTheDocument();
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>)["x-tk-project"]).toBe("tasks-a1b2c3");
    vi.unstubAllGlobals();
  });

  it("shell: Inbox and Review are routes; List, Board, Graph, Insights link to /legacy", async () => {
    await mount("/");
    expect(screen.getByRole("link", { name: "Inbox" })).toHaveAttribute("href", "/inbox");
    expect(screen.getByRole("link", { name: "Review" })).toHaveAttribute("href", "/review");
    for (const view of ["List", "Board", "Graph", "Insights"]) {
      expect(screen.getByRole("link", { name: view })).toHaveAttribute("href", `/legacy/${view.toLowerCase()}`);
    }
  });
});
