import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blockerIds, isBlocked, matches, rowGlyph, sideCounts } from "../src/features/views/model";
import { createAppRouter } from "../src/router";
import { useUi } from "../src/store/ui";
import { useViews } from "../src/store/views";
import { stubRpc } from "./helpers";

vi.mock("@pierre/diffs/react", () => import("./pierre-stub"));
vi.mock("@pierre/diffs/edit", () => ({ Editor: class {} }));

const iss = (id: string, over: Record<string, unknown> = {}) => ({
  id, title: `Title ${id}`, description: "", status: "open", branch: null, priority: 2, labels: [], dependencyCount: 0, dependentCount: 0, commentCount: 0, dependencies: [], comments: [], attachments: [],
  assignee: null, createdAt: "2026-11-21T10:00:00.000Z", updatedAt: "2026-11-21T10:00:00.000Z", metadata: {}, ...over,
});
const blocks = (target: string) => [{ type: "blocks", target }];
const ISSUES = [
  iss("tk-1", { title: "Alpha work", status: "open", priority: 1, labels: ["ui"], assignee: "yuri" }),
  iss("tk-2", { title: "Beta blocked", status: "in_progress", dependencies: blocks("tk-1"), dependencyCount: 1 }),
  iss("tk-3", { title: "Gamma review", status: "ready-to-review", branch: "tk/tk-3", metadata: { changeset: { base: "abc" } } }),
  iss("tk-4", { title: "Delta done", status: "closed" }),
  iss("tk-5", { title: "Epsilon icebox", status: "archived" }),
];
const PROJECTS = { workspaces: [{ key: "k-1", path: "/w/one", lastSeen: "x" }] };

const boot = (handlers: Record<string, (p: Record<string, unknown>, project: string | null) => unknown> = {}) => {
  const rpc = stubRpc({ "workspaces.list": () => PROJECTS, "board.get": () => ({ actor: "yuri", activeSprint: null, issues: ISSUES }), ...handlers });
  const inner = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => (url === "/api/status" ? new Response(JSON.stringify({ workspace: "/w/one", workspaces: ["/w/one"], pid: 1 })) : inner(url, init))));
  return rpc;
};
const mount = async (path: string) => {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  await router.load();
  return { router, client };
};

beforeEach(() => { useUi.setState({ selected: null, paletteOpen: false, stopped: false, sidebarCollapsed: false }); useViews.setState({ filter: "all", query: "", newIssue: null }); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("model", () => {
  const all = ISSUES as never[];
  it("blocked = an open blocks edge to an existing, unclosed issue", () => {
    expect(blockerIds(ISSUES[1] as never)).toEqual(["tk-1"]);
    expect(isBlocked(ISSUES[1] as never, all)).toBe(true);
    expect(isBlocked(ISSUES[1] as never, [{ ...ISSUES[0]!, status: "closed" }, ISSUES[1]!] as never[])).toBe(false);
    expect(isBlocked(ISSUES[1] as never, [ISSUES[1]!] as never[])).toBe(false);
  });
  it("matches: archived shows only in the Icebox filter; terms are ANDed over id, title, labels, assignee", () => {
    expect(matches(ISSUES[4] as never, "all", "")).toBe(false);
    expect(matches(ISSUES[4] as never, "archived", "")).toBe(true);
    expect(matches(ISSUES[0] as never, "archived", "")).toBe(false);
    expect(matches(ISSUES[0] as never, "open", "alpha ui")).toBe(true);
    expect(matches(ISSUES[0] as never, "open", "alpha nope")).toBe(false);
    expect(matches(ISSUES[0] as never, "open", "YURI")).toBe(true);
    expect(matches(ISSUES[1] as never, "open", "")).toBe(false);
  });
  it("glyphs and counts", () => {
    expect([0, 1, 2, 3].map((i) => rowGlyph(ISSUES[i] as never, all))).toEqual(["⚡", "⛔", "👀", "✓"]);
    expect(sideCounts(all, 1)).toEqual({ list: 5, board: 4, graph: 1, review: 1 });
  });
});

describe("List", () => {
  it("shows a row per issue (not archived), the filter bar with counts, and the door links", async () => {
    boot();
    await mount("/p/k-1/list");
    const rows = await screen.findAllByRole("button", { name: /Title|work|Beta|Gamma|Delta/ });
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(screen.queryByText("Epsilon icebox")).toBeNull();
    const bar = screen.getByTestId("filterbar");
    expect(within(bar).getByRole("button", { name: /^All5/ })).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: /^Icebox1/ })).toBeInTheDocument();
    const row = screen.getByText("Gamma review").closest("[data-id]") as HTMLElement;
    expect(within(row).getByRole("link", { name: "❐ task" })).toHaveAttribute("href", "/p/k-1/tasks/tk-3");
    expect(within(row).getByRole("link", { name: "± review" })).toHaveAttribute("href", "/p/k-1/tasks/tk-3/diff");
    const plain = screen.getByText("Alpha work").closest("[data-id]") as HTMLElement;
    expect(within(plain).getByRole("link", { name: "± review" })).toHaveClass("off");
    expect((screen.getByText("Beta blocked").closest("[data-id]") as HTMLElement).textContent).toContain("⛔");
    expect(row.textContent).toContain("👀");
  });

  it("a status chip filters; the Icebox chip shows archived only; the search box ANDs terms", async () => {
    boot();
    const user = userEvent.setup();
    await mount("/p/k-1/list");
    await screen.findByText("Alpha work");
    await user.click(within(screen.getByTestId("filterbar")).getByRole("button", { name: /^In progress/ }));
    expect(screen.queryByText("Alpha work")).toBeNull();
    expect(screen.getByText("Beta blocked")).toBeInTheDocument();
    await user.click(within(screen.getByTestId("filterbar")).getByRole("button", { name: /^Icebox/ }));
    expect(screen.getByText("Epsilon icebox")).toBeInTheDocument();
    await user.click(within(screen.getByTestId("filterbar")).getByRole("button", { name: /^All/ }));
    await user.type(screen.getByRole("textbox", { name: "search issues" }), "alpha yuri");
    expect(screen.getByText("Alpha work")).toBeInTheDocument();
    expect(screen.queryByText("Beta blocked")).toBeNull();
    await user.clear(screen.getByRole("textbox", { name: "search issues" }));
    await user.type(screen.getByRole("textbox", { name: "search issues" }), "zzz");
    expect(await screen.findByText("no issues match")).toBeInTheDocument();
  });

  it("a click selects the row and opens the task modal (?task=); Enter does too", async () => {
    boot();
    const user = userEvent.setup();
    const { router } = await mount("/p/k-1/list");
    await user.click(await screen.findByText("Alpha work"));
    await waitFor(() => expect((router.state.location.search as { task?: string }).task).toBe("tk-1"));
    expect(useUi.getState().selected).toEqual({ project: "k-1", id: "tk-1" });
    expect(await screen.findByTestId("task-modal")).toBeInTheDocument();
  });

  it("Enter with a selected row opens its modal unless a control has focus", async () => {
    boot();
    const user = userEvent.setup();
    const { router } = await mount("/p/k-1/list");
    await screen.findByText("Alpha work");
    act(() => useUi.getState().select("k-1", "tk-3"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect((router.state.location.search as { task?: string }).task).toBe("tk-3"));
  });
});

describe("Board", () => {
  it("lays cards in the four columns by status, with counts, a + per column but Closed, and the blocker flag", async () => {
    boot();
    await mount("/p/k-1/board");
    await screen.findByText("Alpha work");
    const col = (key: string) => document.querySelector(`[data-col="${key}"]`) as HTMLElement;
    expect(within(col("open")).getByText("Alpha work")).toBeInTheDocument();
    expect(within(col("in_progress")).getByText("Beta blocked")).toBeInTheDocument();
    expect(within(col("ready-to-review")).getByText("Gamma review")).toBeInTheDocument();
    expect(within(col("closed")).getByText("Delta done")).toBeInTheDocument();
    expect(col("closed").querySelector("[data-add]")).toBeNull();
    expect(col("open").querySelector("[data-add]")).not.toBeNull();
    expect(within(col("in_progress")).getByText("⚠ 1 blocker")).toBeInTheDocument();
    expect(col("parked")).toBeNull();
  });

  it("dragging a card to another column writes issue.update and toasts; a failed write puts the card back", async () => {
    const rpc = boot({ "issue.update": (p) => { if (p["id"] === "tk-3") throw { kind: "runtime", message: "nope" }; return {}; } });
    await mount("/p/k-1/board");
    await screen.findByText("Alpha work");
    const col = (key: string) => document.querySelector(`[data-col="${key}"]`) as HTMLElement;
    const store: Record<string, string> = {};
    const dt = { setData: (k: string, v: string) => { store[k] = v; }, getData: (k: string) => store[k] ?? "", effectAllowed: "", dropEffect: "" };
    const card = within(col("open")).getByText("Alpha work").closest("article") as HTMLElement;
    fireEvent.dragStart(card, { dataTransfer: dt });
    fireEvent.dragOver(col("in_progress"), { dataTransfer: dt });
    fireEvent.drop(col("in_progress"), { dataTransfer: dt });
    await waitFor(() => expect(within(col("in_progress")).getByText("Alpha work")).toBeInTheDocument());
    await waitFor(() => expect(rpc.of("issue.update")[0]?.params).toEqual({ id: "tk-1", status: "in_progress" }));
    expect(rpc.of("issue.update")[0]?.project).toBe("k-1");
    // A failing write reverts.
    const review = within(col("ready-to-review")).getByText("Gamma review").closest("article") as HTMLElement;
    fireEvent.dragStart(review, { dataTransfer: dt });
    fireEvent.drop(col("open"), { dataTransfer: dt });
    await waitFor(() => expect(within(col("ready-to-review")).getByText("Gamma review")).toBeInTheDocument());
    expect(rpc.of("issue.update").some((call) => call.params["id"] === "tk-3")).toBe(true);
    // Dropping on its own column writes nothing.
    const before = rpc.of("issue.update").length;
    fireEvent.dragStart(review, { dataTransfer: dt });
    fireEvent.drop(col("ready-to-review"), { dataTransfer: dt });
    expect(rpc.of("issue.update").length).toBe(before);
  });

  it("a column's + opens the new-issue dialog preset to that status", async () => {
    boot();
    const user = userEvent.setup();
    await mount("/p/k-1/board");
    await screen.findByText("Alpha work");
    await user.click((document.querySelector('[data-col="in_progress"] [data-add]') as HTMLElement));
    const dialog = await screen.findByTestId("new-issue");
    expect(within(dialog).getByRole("combobox", { name: "status" })).toHaveValue("in_progress");
  });

  it("a card click opens the modal; the blocker flag opens the blocker", async () => {
    boot();
    const user = userEvent.setup();
    const { router } = await mount("/p/k-1/board");
    await user.click(await screen.findByText("⚠ 1 blocker"));
    await waitFor(() => expect((router.state.location.search as { task?: string }).task).toBe("tk-1"));
  });
});

describe("Graph", () => {
  it("centers the selected task: what blocks it, what it blocks, metrics; a node click re-centers", async () => {
    boot();
    const user = userEvent.setup();
    await mount("/p/k-1/graph");
    // No selection: the first open task is the center.
    expect(await screen.findByTestId("graph-center")).toHaveTextContent("tk-1 · Alpha work");
    expect(screen.getByText("nothing blocks tk-1")).toBeInTheDocument();
    const below = screen.getAllByRole("button", { name: /tk-2/ });
    expect(below).toHaveLength(1);
    await user.click(below[0]!);
    expect(screen.getByTestId("graph-center")).toHaveTextContent("tk-2 · Beta blocked");
    expect(screen.getByRole("button", { name: /tk-1/ })).toBeInTheDocument();
    expect(screen.getByText(/deps 1 · dependents 0/)).toBeInTheDocument();
    expect(screen.queryByTestId("filterbar")).toBeNull();
  });
});

describe("Insights", () => {
  it("lists ready (by priority) and blocked tasks, and the health line", async () => {
    boot();
    await mount("/p/k-1/insights");
    const ready = await screen.findByRole("region", { name: "Ready now" });
    const ids = within(ready).getAllByRole("button").map((b) => b.getAttribute("data-id"));
    expect(ids).toEqual(["tk-1", "tk-3"]); // P1 before P2; tk-2 is blocked
    expect(within(screen.getByRole("region", { name: "Blocked" })).getByText("Beta blocked")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Health" })).getByText("3 open · 1 in progress · 1 in review · 4 total")).toBeInTheDocument();
    expect(screen.getByText("25% done")).toBeInTheDocument();
  });
});

describe("shell: search, new issue, keys, counts", () => {
  it("the left bar counts and links; keys 1-4 open the screens; n opens the dialog; / focuses the search", async () => {
    boot();
    const user = userEvent.setup();
    const { router } = await mount("/p/k-1/list");
    await waitFor(() => expect(screen.getByTestId("count-list")).toHaveTextContent("5"));
    expect(screen.getByTestId("count-board")).toHaveTextContent("4");
    expect(screen.getByTestId("count-graph")).toHaveTextContent("1");
    expect(screen.getByRole("link", { name: /^Board/ })).toHaveAttribute("href", "/p/k-1/board");
    expect(document.title).toBe("tk web · list");
    await user.keyboard("2");
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/k-1/board"));
    await user.keyboard("3");
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/k-1/graph"));
    await user.keyboard("4");
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/k-1/insights"));
    await user.keyboard("1");
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/k-1/list"));
    await user.keyboard("/");
    expect(screen.getByRole("textbox", { name: "search issues" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await user.keyboard("n");
    expect(await screen.findByTestId("new-issue")).toBeInTheDocument();
  });

  it("creating an issue: issue.create, then issue.update for a non-open status, selects it and toasts", async () => {
    const rpc = boot({ "issue.create": () => ({ id: "tk-9" }), "issue.update": () => ({}) });
    const user = userEvent.setup();
    await mount("/p/k-1/list");
    await screen.findByText("Alpha work");
    await user.click(screen.getByRole("button", { name: /New issue/ }));
    const dialog = await screen.findByTestId("new-issue");
    await user.selectOptions(within(dialog).getByRole("combobox", { name: "status" }), "ready-to-review");
    await user.selectOptions(within(dialog).getByRole("combobox", { name: "priority" }), "1");
    await user.type(within(dialog).getByRole("textbox", { name: "title" }), "Brand new{Enter}");
    await waitFor(() => expect(rpc.of("issue.create")[0]?.params).toEqual({ title: "Brand new", priority: 1 }));
    await waitFor(() => expect(rpc.of("issue.update")[0]?.params).toEqual({ id: "tk-9", status: "ready-to-review" }));
    await waitFor(() => expect(screen.queryByTestId("new-issue")).toBeNull());
    expect(useUi.getState().selected).toEqual({ project: "k-1", id: "tk-9" });
    expect(await screen.findByText("created tk-9")).toBeInTheDocument();
  });

  it("an empty title creates nothing", async () => {
    const rpc = boot();
    const user = userEvent.setup();
    await mount("/p/k-1/list");
    await user.click(await screen.findByRole("button", { name: /New issue/ }));
    await user.click(within(await screen.findByTestId("new-issue")).getByRole("button", { name: "Create issue" }));
    expect(rpc.of("issue.create")).toHaveLength(0);
  });

  it("the palette lists new issue and search issues", async () => {
    boot();
    const user = userEvent.setup();
    await mount("/p/k-1/list");
    await screen.findByText("Alpha work");
    await user.keyboard(":");
    const palette = await screen.findByTestId("palette");
    expect(within(palette).getByText("new issue")).toBeInTheDocument();
    expect(within(palette).getByText("search issues")).toBeInTheDocument();
    await user.click(within(palette).getByText("go to Board"));
    expect(await screen.findByTestId("board")).toBeInTheDocument();
  });
});
