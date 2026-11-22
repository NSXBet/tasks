import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY, board, fakeRpc, issue, mount, reviewable, taskview } from "./task-helpers";

afterEach(() => vi.unstubAllGlobals());

describe("head, chips, doors", () => {
  it("shows crumbs, id, title, status, chips, open buttons, description and doors for a reviewable task", async () => {
    fakeRpc({ "board.get": () => board([reviewable("t-1", { description: "Make it blue." })]), "review.taskview": () => taskview() });
    await mount(`/p/${KEY}/tasks/t-1`);
    expect(await screen.findByRole("heading", { name: "Title of t-1" })).toBeInTheDocument();
    const crumbs = screen.getByRole("navigation", { name: "breadcrumb" });
    expect(crumbs).toHaveTextContent("tasks›t-1›task");
    expect(crumbs.querySelectorAll("a")).toHaveLength(2);
    expect(screen.getByTestId("status-chip")).toHaveTextContent("ready-to-review");
    expect(await screen.findByText(/^worktree \.worktrees\/tasks-x/)).toHaveAttribute("title", "/repo/.worktrees/tasks-t-1");
    expect(screen.getByText("tk/t-1 → abcdef1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "◧ open diff" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "± review page" })).toHaveAttribute("href", `/p/${KEY}/tasks/t-1/diff`);
    expect(screen.getByText("work already begun — opens the diff")).toBeInTheDocument();
    expect(screen.getByText("Make it blue.")).toBeInTheDocument();
    expect(document.getElementById("mAgent")).toHaveTextContent("agent omp · session s1 finished 2026-11-21 10:30");
    expect(screen.getByText("tk review t-1")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: `${location.origin}/p/${KEY}/tasks/t-1` })).toBeInTheDocument();
  });

  it("an unreviewable task says so and has no description note", async () => {
    fakeRpc({ "board.get": () => board([issue("t-1")]), "review.taskview": () => taskview({ evidence: [] }) });
    await mount(`/p/${KEY}/tasks/t-1`);
    expect(await screen.findByText("no changes to review yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "◧ open diff" })).toBeNull();
    expect(screen.getByText("no description")).toBeInTheDocument();
    expect(document.getElementById("mAgent")).toBeNull();
  });

  it("a failed board load replaces the view with a retry; an unknown task says so", async () => {
    fakeRpc({ "review.taskview": () => taskview() });
    await mount(`/p/${KEY}/tasks/t-1`);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the board");
    expect(screen.getByRole("button", { name: "retry" })).toBeInTheDocument();
  });

  it("no such task on a loaded board", async () => {
    fakeRpc({ "board.get": () => board([issue("t-2")]), "review.taskview": () => taskview() });
    await mount(`/p/${KEY}/tasks/t-1`);
    expect(await screen.findByText("no task t-1")).toBeInTheDocument();
  });
});
