import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY, board, fakeRpc, issue, mount, reviewable, taskview } from "./task-helpers";

afterEach(() => vi.unstubAllGlobals());

const setup = (extra: Record<string, unknown> = {}) =>
  fakeRpc({
    "board.get": () => board([
      reviewable("t-1"), reviewable("t-2", { status: "approved" }), reviewable("t-3", { status: "rejected", attachments: [] }),
      issue("t-4", { status: "in_progress" }), issue("t-5", { status: "closed" }),
    ]),
    "review.taskview": () => taskview(),
    ...extra,
  });

describe("TASKS column", () => {
  it("lists working tasks without a bundle: no toggle, no tally, plain footer", async () => {
    setup();
    await mount(`/p/${KEY}/tasks/t-1`);
    const nav = await screen.findByRole("navigation", { name: "tasks" });
    expect(within(nav).getAllByRole("link").map((a) => a.getAttribute("data-task"))).toEqual(["t-1", "t-2", "t-3", "t-4"]);
    expect(within(nav).queryByRole("group", { name: "tasks filter" })).toBeNull();
    expect(screen.queryByTestId("tally")).toBeNull();
    expect(nav).toHaveTextContent("[ ] switch task");
    expect(nav).not.toHaveTextContent("approve → next");
    expect(within(nav).getByRole("link", { name: /Title of t-1/ })).toHaveAttribute("aria-current", "page");
  });

  it("with a bundle: REVIEW · N / ALL · M, tally, marks and the approve footer", async () => {
    setup();
    await mount(`/p/${KEY}/tasks/t-1?review=t-3,t-1,t-2`);
    const nav = await screen.findByRole("navigation", { name: "tasks" });
    expect(within(nav).getAllByRole("link").map((a) => a.getAttribute("data-task"))).toEqual(["t-3", "t-1", "t-2"]);
    expect(within(nav).getByRole("button", { name: "REVIEW · 3" })).toHaveAttribute("aria-pressed", "true");
    expect(within(nav).getByRole("button", { name: "ALL · 4" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("tally")).toHaveTextContent("1 approved · 1 rejected · 1 left");
    const marks = within(nav).getAllByTestId("mark").map((m) => m.textContent?.replace(/\s+/g, " ").trim());
    expect(marks).toEqual(["◆ ⚠ ✕", "◆", "◆ ✓"]);
    expect(nav).toHaveTextContent("approve → next");
  });

  it("ALL shows every working task, keeps the bundle's marks and drops the tally", async () => {
    setup();
    const user = userEvent.setup();
    await mount(`/p/${KEY}/tasks/t-1?review=t-1,t-2`);
    const nav = await screen.findByRole("navigation", { name: "tasks" });
    await user.click(within(nav).getByRole("button", { name: /^ALL/ }));
    expect(within(nav).getAllByRole("link").map((a) => a.getAttribute("data-task"))).toEqual(["t-1", "t-2", "t-3", "t-4"]);
    expect(screen.queryByTestId("tally")).toBeNull();
    expect(within(nav).getAllByTestId("mark")).toHaveLength(2);
  });

  it("closed counts as approved in the tally", async () => {
    setup();
    await mount(`/p/${KEY}/tasks/t-1?review=t-1,t-5`);
    await screen.findByTestId("tally");
    expect(screen.getByTestId("tally")).toHaveTextContent("1 approved · 0 rejected · 1 left");
  });

  it("a plain click switches task in place and keeps the bundle in the address", async () => {
    setup();
    const user = userEvent.setup();
    const { router } = await mount(`/p/${KEY}/tasks/t-1?review=t-1,t-2`);
    const nav = await screen.findByRole("navigation", { name: "tasks" });
    expect(within(nav).getByRole("link", { name: /Title of t-2/ }).getAttribute("href")).toContain("review=t-1");
    await user.click(within(nav).getByRole("link", { name: /Title of t-2/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${KEY}/tasks/t-2`));
    expect(router.state.location.search).toMatchObject({ review: "t-1,t-2" });
  });

  it("a bundle naming another project reads that project's board and links to it", async () => {
    const rpc = fakeRpc({
      "board.get": (_p, project) => board(project === KEY ? [reviewable("t-1")] : [reviewable("z-9", { title: "Other project task" })]),
      "review.taskview": () => taskview(),
    });
    await mount(`/p/${KEY}/tasks/t-1?review=t-1,other-ffffff:z-9`);
    const link = await screen.findByRole("link", { name: /Other project task/ });
    expect(link.getAttribute("href")).toContain("/p/other-ffffff/tasks/z-9");
    expect(rpc.of("board.get").map((c) => c.project).sort()).toEqual(["other-ffffff", KEY].sort());
  });
});
