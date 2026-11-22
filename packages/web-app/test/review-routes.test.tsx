import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isReviewable } from "../src/review/pages";
import { createAppRouter } from "../src/router";
import { payload, stubRpc, threadList } from "./helpers";

vi.mock("@pierre/diffs/react", () => import("./pierre-stub"));
vi.mock("@pierre/diffs/edit", () => ({ Editor: class {} }));

afterEach(() => { vi.unstubAllGlobals(); });

const handlers = (over: Record<string, (p: Record<string, unknown>) => unknown> = {}) => ({
  "board.get": () => ({ actor: "yuri", issues: [] }),
  "review.get": () => payload(),
  "review.thread.list": () => threadList([]),
  ...over,
});

describe("routes", () => {
  const mount = async (path: string) => {
    const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
    await router.load();
    return router;
  };

  it("the reviewable rule: a branch and a pinned changeset base", () => {
    expect(isReviewable({ branch: "tk/x", metadata: { changeset: { base: "abc" } } })).toBe(true);
    expect(isReviewable({ branch: "tk/x", metadata: {} })).toBe(false);
    expect(isReviewable({ branch: "", metadata: { changeset: { base: "abc" } } })).toBe(false);
    expect(isReviewable({ metadata: null })).toBe(false);
  });

  it("/diff on a task without a branch and base says what it needs", async () => {
    stubRpc({ "issue.show": () => ({ id: "tk-1", title: "t", metadata: {} }) });
    await mount("/p/k-1/tasks/tk-1/diff");
    expect(await screen.findByText(/no changes to review yet on tk-1/)).toHaveTextContent("tk work");
  });

  it("/file with neither path nor evidence falls back to the task page", async () => {
    stubRpc({ "issue.show": () => ({ id: "tk-1", title: "Back at the task" }) });
    const router = await mount("/p/k-1/tasks/tk-1/file");
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/k-1/tasks/tk-1"));
  });

  it("/file?path= and /diff?file= keep their search in the router state", async () => {
    stubRpc(handlers({ "issue.show": () => ({ id: "tk-1", title: "t", branch: "tk/tk-1", metadata: { changeset: { base: "abc" } } }), "review.file.read": () => ({ contents: "x" }) }));
    const router = await mount("/p/k-1/tasks/tk-1/diff?file=src%2Fb.ts");
    expect(router.state.location.search).toEqual({ file: "src/b.ts" });
    expect(await screen.findByTestId("diff-page")).toBeInTheDocument();
    await router.navigate({ to: "/p/$key/tasks/$id/file", params: { key: "k-1", id: "tk-1" }, search: { evidence: "ev-aaaaaa" } });
    expect(await screen.findByTestId("evidence-view")).toBeInTheDocument();
  });
});
