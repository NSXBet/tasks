import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppRouter } from "../src/router";
import { useUi } from "../src/store/ui";
import { stubRpc, payload, threadList } from "./helpers";

vi.mock("@pierre/diffs/react", () => import("./pierre-stub"));
vi.mock("@pierre/diffs/edit", () => ({ Editor: class {} }));

const rv = (id: string, over: Record<string, unknown> = {}) => ({
  id, title: `Title ${id}`, description: "", status: "ready-to-review", branch: `tk/${id}`, priority: 2, labels: [], dependencyCount: 0, commentCount: 0, dependencies: [], comments: [], attachments: [],
  assignee: null, createdAt: "2026-11-21T10:00:00.000Z", updatedAt: "2026-11-21T10:00:00.000Z", metadata: { changeset: { base: "abc1234" } }, ...over,
});
const plain = (id: string) => rv(id, { status: "open", branch: null, metadata: {} });

const PROJECTS = { workspaces: [{ key: "k-1", path: "/w/one", lastSeen: "x" }, { key: "k-2", path: "/w/two", lastSeen: "x" }] };

let stopCalls = 0;
const boot = (handlers: Record<string, (p: Record<string, unknown>, project: string | null) => unknown>) => {
  const rpc = stubRpc({ "workspaces.list": () => PROJECTS, "review.get": () => payload(), "review.thread.list": () => threadList([]), ...handlers });
  const inner = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/status") return new Response(JSON.stringify({ workspace: "/w/one", workspaces: ["/w/one", "/w/two"], pid: 1 }));
    if (url === "/api/stop") { stopCalls++; return new Response("{}"); }
    return inner(url, init);
  }));
  return rpc;
};

const mount = async (path: string) => {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  await router.load();
  return router;
};

beforeEach(() => { stopCalls = 0; useUi.setState({ selected: null, paletteOpen: false, stopped: false, sidebarCollapsed: false }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("/review", () => {
  it("replaces itself with the diff page of the first reviewable task, in the server's project", async () => {
    boot({ "board.get": () => ({ actor: "yuri", issues: [plain("tk-0"), rv("tk-1"), rv("tk-2")] }), "issue.show": () => rv("tk-1") });
    const router = await mount("/review");
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/k-1/tasks/tk-1/diff"));
    expect(router.history.length).toBe(1); // replaced, not pushed
  });

  it("prefers the selected task, and an unknown or unreviewable selection falls back to the first", async () => {
    boot({ "board.get": () => ({ actor: "yuri", issues: [plain("tk-0"), rv("tk-1"), rv("tk-2")] }), "issue.show": () => rv("tk-2") });
    useUi.setState({ selected: { project: "k-1", id: "tk-2" } });
    let router = await mount("/p/k-1/review");
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/k-1/tasks/tk-2/diff"));
    document.body.innerHTML = "";
    useUi.setState({ selected: { project: "k-1", id: "tk-0" } });
    router = await mount("/p/k-1/review");
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/k-1/tasks/tk-1/diff"));
  });

  it("with ?review= the bundle's order wins, qualified entries may name another project, the bundle rides along", async () => {
    boot({
      "board.get": (_p, project) => ({ actor: "yuri", issues: project === "k-2" ? [rv("tk-9")] : [rv("tk-1"), rv("tk-2")] }),
      "issue.show": () => rv("tk-2"),
    });
    const router = await mount("/p/k-1/review?review=tk-0,tk-2,k-2:tk-9,tk-1");
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/k-1/tasks/tk-2/diff"));
    expect(router.state.location.search).toMatchObject({ review: "tk-0,tk-2,k-2:tk-9,tk-1" });
    document.body.innerHTML = "";
    const other = await mount("/p/k-1/review?review=k-2:tk-9,tk-1");
    await waitFor(() => expect(other.state.location.pathname).toBe("/p/k-2/tasks/tk-9/diff"));
  });

  it("says so when nothing is reviewable", async () => {
    boot({ "board.get": () => ({ actor: "yuri", issues: [plain("tk-0")] }) });
    const router = await mount("/review");
    expect(await screen.findByText(/no reviewable issues/)).toHaveTextContent("tk work");
    expect(router.state.location.pathname).toBe("/review");
  });
});

describe("shell", () => {
  it("Review is in the sidebar with its count and points at the new review; the actor and the project picker show", async () => {
    boot({ "board.get": () => ({ actor: "yuri", issues: [plain("tk-0"), rv("tk-1"), rv("tk-2")] }) });
    await mount("/p/k-1");
    const link = await screen.findByRole("link", { name: /Review/ });
    expect(link).toHaveAttribute("href", "/p/k-1/review");
    await waitFor(() => expect(screen.getByTestId("review-count")).toHaveTextContent("2"));
    expect(screen.getByTestId("actor")).toHaveTextContent("yuri");
    expect(screen.getByRole("combobox", { name: "project" })).toHaveValue("k-1");
    expect(document.title).toBe("tk web · home");
  });

  it("keys: 5 opens review, 6 the inbox, \\ toggles the sidebar; nothing fires while typing or in a dialog", async () => {
    boot({ "board.get": () => ({ actor: "yuri", issues: [rv("tk-1")] }), "issue.show": () => rv("tk-1") });
    const user = userEvent.setup();
    const router = await mount("/p/k-1");
    await screen.findByRole("link", { name: /Review/ });
    await user.keyboard("6");
    await waitFor(() => expect(router.state.location.pathname).toBe("/inbox"));
    await user.keyboard("\\");
    expect(screen.queryByRole("navigation", { name: "tk web" })).toBeNull();
    expect(localStorage.getItem("tk.web.sidebar")).toBe("1");
    await user.keyboard("\\");
    expect(screen.getByRole("navigation", { name: "tk web" })).toBeInTheDocument();
    await user.keyboard("5");
    await waitFor(() => expect(router.state.location.pathname).toMatch(/\/p\/k-1\/tasks\/tk-1\/diff$/));
    const select = screen.getByRole("combobox", { name: "project" });
    select.focus();
    await user.keyboard("6");
    expect(router.state.location.pathname).not.toBe("/inbox");
  });

  it("palette: rows for the selected task by its state; Enter runs a row", async () => {
    const rpc = boot({ "board.get": () => ({ actor: "yuri", issues: [rv("tk-1"), plain("tk-3")] }), "issue.update": () => ({}), "issue.claim": () => ({}) });
    const user = userEvent.setup();
    await mount("/p/k-1");
    useUi.getState().select("k-1", "tk-1");
    await user.keyboard(":");
    const box = await screen.findByRole("textbox", { name: "command" });
    expect(await screen.findByText("open diff tk-1")).toBeInTheDocument();
    expect(screen.queryByText("review tk-1")).toBeNull(); // ready-to-review: the diff row instead
    expect(screen.getByText("send tk-1 to review")).toBeInTheDocument();
    await user.type(box, "close");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(rpc.of("issue.update")[0]?.params).toEqual({ id: "tk-1", status: "closed" }));
    // a task in progress gets `review`, not `open diff`
    act(() => useUi.getState().select("k-1", "tk-3"));
    await user.keyboard(":");
    expect(await screen.findByText("start tk-3")).toBeInTheDocument();
    expect(screen.queryByText("open diff tk-3")).toBeNull();
  });

  it("stop: two clicks within 4 s call /api/stop and show the stopped overlay", async () => {
    boot({ "board.get": () => ({ actor: "yuri", issues: [] }) });
    const user = userEvent.setup();
    await mount("/p/k-1");
    const stop = await screen.findByRole("button", { name: /stop/ });
    await user.click(stop);
    expect(stopCalls).toBe(0);
    expect(stop).toHaveTextContent("sure?");
    await user.click(stop);
    expect(await screen.findByTestId("stopped")).toBeInTheDocument();
    expect(stopCalls).toBe(1);
  });
});

describe("task modal", () => {
  const modalHandlers = () => {
    const issue = rv("tk-1", { commentCount: 2, comments: [{ author: "ana", text: "see evidence:ev-aaaaaa", createdAt: "2026-11-21T10:00:00.000Z" }], attachments: [{ kind: "blob", id: "ev-aaaaaa", name: "a.png", mime: "image/png", size: 10 }], metadata: { changeset: { base: "abc1234" }, reviewThreads: { threads: [{ status: "open" }, { status: "resolved" }] } } });
    return { issue, handlers: { "board.get": () => ({ actor: "yuri", issues: [issue, plain("tk-3")] }), "review.taskview": () => ({ evidence: [{ id: "ev-aaaaaa", name: "a.png", mime: "image/png", kind: null }], changes: [], minimap: [], sessions: [], workspace: {}, comments: { counts: {}, rows: [] } }), "issue.update": () => ({}), "issue.comment": () => ({}) } };
  };

  it("?task=<id> opens the modal over the current view; edits and comments go through the verbs", async () => {
    const { handlers } = modalHandlers();
    const rpc = boot(handlers);
    const user = userEvent.setup();
    const router = await mount("/p/k-1?task=tk-1");
    const modal = await screen.findByTestId("task-modal");
    expect(within(modal).getByLabelText("title")).toHaveValue("Title tk-1");
    expect(within(modal).getByText("comments 2 · 1 open 1 ✓")).toBeInTheDocument();
    expect(within(modal).getByTestId("task-doors")).toHaveTextContent("❐ task");
    expect(within(modal).getByTestId("task-doors")).toHaveTextContent("± review");
    expect(within(modal).getByText("tk review tk-1")).toBeInTheDocument();
    expect(within(modal).getByTestId("attachments")).toHaveTextContent("a.png");
    // the evidence reference in a comment renders as an image
    expect((await within(modal).findAllByAltText("a.png")).some((el) => el.classList.contains("evimg"))).toBe(true);
    await user.click(within(modal).getByRole("button", { name: "closed" }));
    await waitFor(() => expect(rpc.of("issue.update")[0]?.params).toEqual({ id: "tk-1", status: "closed" }));
    await user.click(within(modal).getByRole("button", { name: "raise priority" }));
    await waitFor(() => expect(rpc.of("issue.update")[1]?.params).toEqual({ id: "tk-1", priority: 1 }));
    await user.type(within(modal).getByLabelText("add a comment"), "ship it{Enter}");
    await waitFor(() => expect(rpc.of("issue.comment")[0]?.params).toEqual({ id: "tk-1", body: "ship it" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("task-modal")).toBeNull());
    expect(router.state.location.search).not.toHaveProperty("task");
  });

  it("the ± review door of a task without a changeset is dimmed", async () => {
    const { handlers } = modalHandlers();
    boot(handlers);
    await mount("/p/k-1?task=tk-3");
    const modal = await screen.findByTestId("task-modal");
    expect(within(modal).getByRole("link", { name: "± review" })).toHaveStyle({ opacity: "0.45" });
  });

  it("a blocker chip opens that task's modal; sprint buttons follow the active sprint", async () => {
    const blocked = rv("tk-1", { dependencies: [{ type: "blocks", target: "tk-3" }], sprintId: null });
    const rpc = boot({ "board.get": () => ({ actor: "yuri", activeSprint: { id: "sp-1" }, issues: [blocked, plain("tk-3")] }), "review.taskview": () => ({}), "sprint.add": () => ({}) });
    const user = userEvent.setup();
    const router = await mount("/p/k-1?task=tk-1");
    const modal = await screen.findByTestId("task-modal");
    await user.click(within(modal).getByRole("button", { name: "tk-3" }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ task: "tk-3" }));
    await user.click(await screen.findByRole("button", { name: "+ sprint" }));
    await waitFor(() => expect(rpc.of("sprint.add")[0]?.params).toEqual({ id: "tk-3" }));
  });
});
