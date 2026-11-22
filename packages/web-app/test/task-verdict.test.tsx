import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY, board, fakeRpc, issue, mount, reviewable, taskview } from "./task-helpers";

afterEach(() => vi.unstubAllGlobals());

/** A board whose statuses move when issue.update is called, like the real server. */
const live = (initial: readonly Record<string, unknown>[], failOn?: string) => {
  const state = initial.map((i) => ({ ...i }));
  return fakeRpc({
    "board.get": () => board(state.map((i) => ({ ...i }))),
    "review.taskview": () => taskview(),
    "issue.update": (params) => {
      if (failOn !== undefined && params["id"] === failOn) throw new Error("transition refused");
      const row = state.find((i) => i["id"] === params["id"])!;
      row["status"] = params["status"];
      return row;
    },
  });
};

describe("verdict row", () => {
  it("is absent for tasks that are not ready-to-review, approved or rejected", async () => {
    live([issue("t-1", { status: "in_progress" })]);
    await mount(`/p/${KEY}/tasks/t-1`);
    await screen.findByRole("heading", { name: "Title of t-1" });
    expect(document.getElementById("tVerdictRow")).toBeNull();
  });

  it("approve without a bundle writes issue.update {status} (not issue.status), stays put, and labels plain 'approve'", async () => {
    const rpc = live([reviewable("t-1"), reviewable("t-2")]);
    const user = userEvent.setup();
    const { router } = await mount(`/p/${KEY}/tasks/t-1`);
    const approve = await screen.findByRole("button", { name: "✓ approve" });
    expect(screen.getByText(/verdict lands on this task only$/)).toBeInTheDocument();
    await user.click(approve);
    await waitFor(() => expect(rpc.of("issue.update")).toHaveLength(1));
    expect(rpc.of("issue.update")[0]).toMatchObject({ params: { id: "t-1", status: "approved" }, project: KEY });
    expect(rpc.of("issue.status")).toHaveLength(0);
    expect(await screen.findByRole("button", { name: "✓ approved" })).toBeDisabled();
    expect(router.state.location.pathname).toBe(`/p/${KEY}/tasks/t-1`);
    expect(rpc.of("review.thread.create")).toHaveLength(0);
  });

  it("approve → next with a bundle: the next undecided task in bundle order, wrapping, skipping decided ones", async () => {
    live([reviewable("t-1"), reviewable("t-2", { status: "approved" }), reviewable("t-3"), reviewable("t-0")]);
    const user = userEvent.setup();
    const { router } = await mount(`/p/${KEY}/tasks/t-3?review=t-3,t-0,t-2,t-1`);
    expect(await screen.findByText(/approve moves to Title of t-0/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "✓ approve → next" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${KEY}/tasks/t-0`));
    expect(router.state.location.search).toMatchObject({ review: "t-3,t-0,t-2,t-1" });
    // t-3 is now approved; from t-0 the next left task wraps past approved t-2 to t-1.
    expect(await screen.findByText(/approve moves to Title of t-1/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "✓ approve → next" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${KEY}/tasks/t-1`));
    // nothing left but this one: plain approve, no move
    expect(await screen.findByRole("button", { name: "✓ approve" })).toBeInTheDocument();
  });

  it("reject writes the status and never advances; a rejected task shows ✕ rejected and can still be approved", async () => {
    const rpc = live([reviewable("t-1"), reviewable("t-2")]);
    const user = userEvent.setup();
    const { router } = await mount(`/p/${KEY}/tasks/t-1?review=t-1,t-2`);
    await user.click(await screen.findByRole("button", { name: "✕ reject" }));
    await waitFor(() => expect(rpc.of("issue.update")[0]?.params).toMatchObject({ id: "t-1", status: "rejected" }));
    expect(await screen.findByRole("button", { name: "✕ rejected" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /✓ approve/ })).toBeEnabled();
    expect(router.state.location.pathname).toBe(`/p/${KEY}/tasks/t-1`);
    expect(screen.getByTestId("tally")).toHaveTextContent("0 approved · 1 rejected · 1 left");
  });

  it("a refused write toasts red, leaves the view and does not advance", async () => {
    live([reviewable("t-1"), reviewable("t-2")], "t-1");
    const user = userEvent.setup();
    const { router } = await mount(`/p/${KEY}/tasks/t-1?review=t-1,t-2`);
    await user.click(await screen.findByRole("button", { name: "✓ approve → next" }));
    const toast = await screen.findByTestId("toast");
    expect(toast).toHaveAttribute("data-variant", "error");
    expect(toast).toHaveTextContent("transition refused");
    expect(router.state.location.pathname).toBe(`/p/${KEY}/tasks/t-1`);
    expect(screen.getByRole("heading", { name: "Title of t-1" })).toBeInTheDocument();
  });

  it("a closed approved task does not advance", async () => {
    live([reviewable("t-1", { status: "approved" }), reviewable("t-2")]);
    await mount(`/p/${KEY}/tasks/t-1?review=t-1,t-2`);
    expect(await screen.findByRole("button", { name: "✓ approved" })).toBeDisabled();
    expect(screen.queryByText(/approve moves to/)).toBeNull();
  });
});
