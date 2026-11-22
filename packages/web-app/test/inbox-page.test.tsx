import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SEEN_KEY, useInboxSeen } from "../src/features/inbox/model";
import { createAppRouter } from "../src/router";
import { stubRpc } from "./helpers";

const ALPHA = "alpha-111111";
const BETA = "beta-222222";
const now = new Date().toISOString();

const askBody = [
  "I need two decisions before I go on.",
  "",
  ":::question",
  "Which storage?",
  "- [ ] Files — simplest",
  "- [ ] SQLite — indexed",
  "Recommended: SQLite",
  "Stopped: cannot write the schema",
  ":::",
  "",
  ":::question-multi",
  "Which targets?",
  "- [ ] Web",
  "- [ ] TUI",
  "Holds up: the release",
  ":::",
].join("\n");

const asking = {
  task: "a-1", id: "a-1", title: "Pick the storage", status: "in_progress", thread: "m-1", from: "agent", author: "claude", session: "sess-1234abcd",
  at: now, updatedAt: now, body: askBody, attachments: [], replies: [], state: "open", unanswered: ["q1", "q2"],
  questions: [
    { key: "q1", kind: "single", prompt: "Which storage?", choices: [{ label: "Files", description: "simplest" }, { label: "SQLite", description: "indexed" }], recommended: "SQLite", stopped: "cannot write the schema" },
    { key: "q2", kind: "multi", prompt: "Which targets?", choices: [{ label: "Web" }, { label: "TUI" }], holdsUp: "the release" },
  ],
};
const saying = { ...asking, task: "b-1", id: "b-1", title: "Report from beta", thread: "m-2", session: "sess-b", body: "All **done** here.", questions: [], unanswered: [] };

const mount = async (path: string) => {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  await router.load();
  return router;
};

const handlers = (answered: { params?: Record<string, unknown> } = {}) => stubRpc({
  "message.inbox": () => ({ workspaces: [{ key: ALPHA, path: "/w/alpha", value: [asking] }, { key: BETA, path: "/w/beta", value: [saying] }], skipped: [] }),
  "issue.list": () => ({ workspaces: [{ key: BETA, path: "/w/beta", value: [{ id: "b-9", title: "Review me", status: "ready-to-review", updatedAt: now }] }], skipped: [] }),
  "workspaces.list": () => ({ workspaces: [{ key: ALPHA, path: "/w/alpha", lastSeen: now }, { key: BETA, path: "/w/beta", lastSeen: now }] }),
  "message.list": (params, project) => ({ messages: project === ALPHA && params["id"] === "a-1" ? [asking] : [saying], counts: { total: 1, open: 1, answered: 0, openQuestions: 2 } }),
  "message.answer": (params) => { answered.params = params; return { ...asking, state: "answered", unanswered: [] }; },
});

beforeEach(() => { localStorage.removeItem(SEEN_KEY); useInboxSeen.setState({ seen: {} }); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("Inbox page", () => {
  it("lists tasks across projects in Plannotator's groups, with project, id, title, who asked, unread dot and open questions", async () => {
    const rpc = handlers();
    await mount("/inbox");
    const rows = await screen.findAllByTestId("inbox-row");
    expect(rows.map((row) => [row.getAttribute("data-row"), row.getAttribute("data-group")])).toEqual([
      [`${ALPHA}:a-1`, "stopped"],
      [`${BETA}:b-1`, "new"],
      [`${BETA}:b-9`, "review"],
    ]);
    const first = rows[0]!;
    expect(within(first).getByText("alpha")).toBeInTheDocument();
    expect(within(first).getByText("a-1")).toBeInTheDocument();
    expect(within(first).getByText("Pick the storage")).toBeInTheDocument();
    expect(within(first).getByText("claude")).toBeInTheDocument();
    expect(within(first).getByTestId("open-questions")).toHaveTextContent("2 questions");
    expect(within(first).getByTestId("unread-dot")).toBeInTheDocument();
    expect(screen.getAllByTestId("inbox-group").map((group) => group.getAttribute("aria-label"))).toEqual(["Stopped on you", "New since you looked", "Ready to review"]);
    // Every project in one call each: the all-projects header.
    expect(rpc.of("message.inbox")[0]!.project).toBe("*");
    expect(rpc.of("message.inbox")[0]!.params).toEqual({ all: true, answered: true });
    expect(rpc.of("issue.list")[0]!.params).toEqual({ status: "ready-to-review" });
  });

  it("/p/<key>/inbox starts filtered; the filter switches between one project and all", async () => {
    handlers();
    const router = await mount(`/p/${BETA}/inbox`);
    await waitFor(() => expect(screen.getAllByTestId("inbox-row").map((row) => row.getAttribute("data-row"))).toEqual([`${BETA}:b-1`, `${BETA}:b-9`]));
    const filter = screen.getByTestId("project-filter");
    await waitFor(() => expect(within(filter).getAllByRole("option").length).toBe(3));
    await userEvent.selectOptions(filter, "");
    await waitFor(() => expect(router.state.location.pathname).toBe("/inbox"));
    await waitFor(() => expect(screen.getAllByTestId("inbox-row")).toHaveLength(3));
    // `/inbox` and `/p/<key>/inbox` are two routes: the select is a new element there.
    await userEvent.selectOptions(screen.getByTestId("project-filter"), ALPHA);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${ALPHA}/inbox`));
    expect(screen.getAllByTestId("inbox-row").map((row) => row.getAttribute("data-row"))).toEqual([`${ALPHA}:a-1`]);
  });

  it("opens a thread: markdown, question cards (Recommended, Stopped, Holds up, Other), one Send with every answer and the note", async () => {
    const answered: { params?: Record<string, unknown> } = {};
    const rpc = handlers(answered);
    const router = await mount("/inbox");
    const user = userEvent.setup();
    await user.click((await screen.findAllByTestId("inbox-row"))[0]!);
    await waitFor(() => expect(router.state.location.search).toEqual({ t: `${ALPHA}:a-1` }));
    const thread = await screen.findByTestId("inbox-thread");
    expect(within(thread).getByText("I need two decisions before I go on.")).toBeInTheDocument();
    const cards = within(thread).getAllByTestId("question-card");
    expect(cards).toHaveLength(2);
    const [storage, targets] = cards as [HTMLElement, HTMLElement];
    expect(within(storage).getByText("Question 1 of 2")).toBeInTheDocument();
    expect(within(storage).getByText("Stopped")).toBeInTheDocument();
    expect(within(storage).getByText("Recommended")).toBeInTheDocument();
    expect(within(storage).getByText("Open")).toBeInTheDocument();
    expect(within(targets).getByText("Holds up")).toBeInTheDocument();
    expect(within(targets).getAllByRole("checkbox")).toHaveLength(2);
    // Reading the row cleared its dot.
    await waitFor(() => expect(within(screen.getAllByTestId("inbox-row")[0]!).queryByTestId("unread-dot")).toBeNull());

    await user.click(within(storage).getByRole("button", { name: "Accept recommended" }));
    expect(within(storage).getByRole("radio", { name: /SQLite/ })).toBeChecked();
    expect(within(storage).getByText("Answered")).toBeInTheDocument();
    expect(within(storage).queryByRole("button", { name: "Accept recommended" })).toBeNull();
    await user.click(within(targets).getByRole("checkbox", { name: /Web/ }));
    await user.type(within(targets).getByRole("textbox", { name: "Other answer to question 2" }), "CLI too");
    await user.type(within(thread).getByRole("textbox", { name: "reply" }), "Go ahead.");
    await user.click(within(thread).getByRole("button", { name: /Send/ }));
    await waitFor(() => expect(rpc.of("message.answer")).toHaveLength(1));
    expect(rpc.of("message.answer")[0]!.project).toBe(ALPHA);
    expect(answered.params).toEqual({ id: "a-1", thread: "m-1", answers: { q1: ["SQLite"], q2: ["Web"] }, note: "Go ahead.\n\nQ2 other: CLI too" });
  });

  it("a ready-to-review row opens the Review screen with the review queue", async () => {
    handlers();
    const router = await mount("/inbox");
    const user = userEvent.setup();
    const review = (await screen.findAllByTestId("inbox-row")).find((row) => row.getAttribute("data-row") === `${BETA}:b-9`)!;
    await user.click(review);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${BETA}/tasks/b-9`));
    expect(router.state.location.search).toMatchObject({ review: `${BETA}:b-9` });
  });
});
