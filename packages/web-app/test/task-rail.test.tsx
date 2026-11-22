import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useArtifactViews } from "../src/features/task/diff-mount";
import { KEY, board, fakeRpc, mount, reviewable, taskview } from "./task-helpers";

afterEach(() => vi.unstubAllGlobals());

const CHANGES = [
  { kind: "dir", depth: 0, name: "src/", path: "src", status: null, needsReview: true },
  { kind: "file", depth: 1, name: "a.ts", path: "src/a.ts", status: "M", needsReview: true },
  { kind: "file", depth: 1, name: "b.ts", path: "src/b.ts", status: "A", needsReview: false },
  { kind: "file", depth: 0, name: "old.ts", path: "old.ts", status: "D", needsReview: false },
];

const standard = (view: Record<string, unknown> = {}, extra: Record<string, (p: Record<string, unknown>, project: string) => unknown> = {}) =>
  fakeRpc({ "board.get": () => board([reviewable("t-1")]), "review.taskview": () => taskview({ changes: CHANGES, ...view }), ...extra });

const rail = async () => within(await screen.findByRole("tablist", { name: "task rail" }).then((el) => el.parentElement!));

describe("rail tabs", () => {
  it("opens on CHANGES; clicks and arrow keys switch panels without refetching; the choice survives a refresh", async () => {
    const rpc = standard();
    const user = userEvent.setup();
    const { client } = await mount(`/p/${KEY}/tasks/t-1`);
    const r = await rail();
    expect(await r.findByRole("tab", { name: "CHANGES" })).toHaveAttribute("aria-selected", "true");
    const fetched = rpc.of("review.taskview").length;
    await user.click(r.getByRole("tab", { name: "WORKSPC" }));
    expect(r.getByRole("tab", { name: "WORKSPC" })).toHaveAttribute("aria-selected", "true");
    expect(document.getElementById("rpanel-workspace")).not.toHaveAttribute("hidden");
    expect(document.getElementById("rpanel-changes")).toHaveAttribute("hidden");
    r.getByRole("tab", { name: "WORKSPC" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(r.getByRole("tab", { name: "MINIMAP" })).toHaveAttribute("aria-selected", "true");
    expect(r.getByRole("tab", { name: "MINIMAP" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(r.getByRole("tab", { name: "SESSIONS" })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowLeft}");
    expect(r.getByRole("tab", { name: "MINIMAP" })).toHaveAttribute("aria-selected", "true");
    expect(rpc.of("review.taskview")).toHaveLength(fetched);
    await client.invalidateQueries({ queryKey: ["rpc"] });
    await waitFor(() => expect(rpc.of("review.taskview").length).toBeGreaterThan(fetched));
    expect(r.getByRole("tab", { name: "MINIMAP" })).toHaveAttribute("aria-selected", "true");
  });

  it("a second click on CHANGES opens the diff (modal opener)", async () => {
    standard();
    const openDiff = vi.fn();
    useArtifactViews.setState({ openDiff });
    const user = userEvent.setup();
    await mount(`/p/${KEY}/tasks/t-1`);
    const r = await rail();
    await user.click(await r.findByRole("tab", { name: "CHANGES" }));
    expect(openDiff).toHaveBeenCalledWith(KEY, "t-1", null, null);
  });
});

describe("CHANGES", () => {
  it("lists folders and files with status pills, dots, indent, file links to the diff and an ALL / TO REVIEW filter", async () => {
    standard();
    const openDiff = vi.fn();
    useArtifactViews.setState({ openDiff });
    const user = userEvent.setup();
    await mount(`/p/${KEY}/tasks/t-1`);
    const panel = within(await waitFor(() => { const el = document.getElementById("rpanel-changes"); expect(el?.textContent).toContain("a.ts"); return el!; }));
    expect(panel.getByRole("button", { name: "ALL (3)" })).toBeInTheDocument();
    expect(panel.getByRole("button", { name: "TO REVIEW (1)" })).toBeInTheDocument();
    const a = panel.getByRole("link", { name: /a\.ts/ });
    expect(a).toHaveAttribute("href", `/p/${KEY}/tasks/t-1/diff?file=src%2Fa.ts`);
    expect(a).toHaveStyle({ paddingLeft: "16px" });
    expect(a).toHaveTextContent("M");
    expect(a.querySelector("[title='needs review']")).not.toBeNull();
    expect(panel.getByText("▸ src/")).toBeInTheDocument();
    await user.click(a);
    expect(openDiff).toHaveBeenCalledWith(KEY, "t-1", "src/a.ts", null);
    await user.click(panel.getByRole("button", { name: "TO REVIEW (1)" }));
    expect(panel.queryByRole("link", { name: /b\.ts/ })).toBeNull();
    expect(panel.getByRole("link", { name: /a\.ts/ })).toBeInTheDocument();
    expect(panel.getByText(/live from the worktree/)).toBeInTheDocument();
  });

  it("empty texts: branch without changes, and no branch", async () => {
    standard({ changes: [] });
    await mount(`/p/${KEY}/tasks/t-1`);
    expect(await screen.findByText("no changes against base yet")).toBeInTheDocument();
  });

  it("no branch yet points at tk work", async () => {
    standard({ changes: [], workspace: { branch: null, base: null, worktree: null, worktreeLabel: null, host: "box", dirty: null, pr: null } });
    await mount(`/p/${KEY}/tasks/t-1`);
    expect(await screen.findByText(/no branch yet/)).toHaveTextContent("tk work t-1");
  });
});

describe("SESSIONS and MINIMAP", () => {
  it("shows the session table or the empty text", async () => {
    standard({ sessions: [{ state: "done", label: "omp s1", updatedAt: new Date(Date.now() - 3 * 3600_000).toISOString() }] });
    await mount(`/p/${KEY}/tasks/t-1`);
    const panel = within(await waitFor(() => { const el = document.getElementById("rpanel-sessions"); expect(el?.textContent).toContain("omp s1"); return el!; }));
    expect(panel.getByText("AGENT RUNS ON THE TASK")).toBeInTheDocument();
    expect(panel.getByText("DONE")).toBeInTheDocument();
    expect(panel.getByText("3h")).toBeInTheDocument();
  });

  it("empty sessions", async () => {
    standard();
    await mount(`/p/${KEY}/tasks/t-1`);
    expect(await screen.findByText("no agent sessions recorded")).toBeInTheDocument();
  });

  it("minimap bars: height max(8, min(100, size*100))%, red for deletions, jump to the diff at the hunk", async () => {
    standard({ minimap: [{ path: "a.ts", hunkIndex: 0, size: 1, tone: "add" }, { path: "a.ts", hunkIndex: 1, size: 0.01, tone: "del" }] });
    const openDiff = vi.fn();
    useArtifactViews.setState({ openDiff });
    const user = userEvent.setup();
    await mount(`/p/${KEY}/tasks/t-1`);
    const bars = await screen.findAllByTestId("minimap-bar");
    expect(bars[0]).toHaveStyle({ height: "100.0%" });
    expect(bars[1]).toHaveStyle({ height: "8.0%" });
    expect(bars[0]!.className).toContain("emerald");
    expect(bars[1]!.className).toContain("red");
    await user.click(bars[1]!);
    expect(openDiff).toHaveBeenCalledWith(KEY, "t-1", "a.ts", 1);
  });

  it("minimap empty", async () => {
    standard({ minimap: [] });
    await mount(`/p/${KEY}/tasks/t-1`);
    expect(await screen.findByText("no hunks yet")).toBeInTheDocument();
  });
});

describe("WORKSPC", () => {
  it("shows branch, worktree, host, state and a PR link (http(s) only, noopener noreferrer)", async () => {
    standard({ workspace: { branch: "tk/t-1", base: "abcdef1234567", worktree: "/r/.worktrees/t-1", worktreeLabel: ".worktrees/t-1", host: "box", dirty: 0, pr: { number: 7, state: "open", url: "https://example.test/pr/7" } } });
    await mount(`/p/${KEY}/tasks/t-1`);
    await userEvent.click(await screen.findByRole("tab", { name: "WORKSPC" }));
    const panel = within(await waitFor(() => { const el = document.getElementById("rpanel-workspace"); expect(el?.textContent).toContain("box"); return el!; }));
    expect(panel.getByText("tk/t-1 → abcdef1")).toBeInTheDocument();
    expect(panel.getByText(".worktrees/t-1")).toHaveAttribute("title", "/r/.worktrees/t-1");
    expect(panel.getByText("clean")).toBeInTheDocument();
    const pr = panel.getByRole("link", { name: "PR #7 · open" });
    expect(pr).toHaveAttribute("rel", "noopener noreferrer");
    expect(pr).toHaveAttribute("target", "_blank");
    expect(panel.getByRole("button", { name: "refresh pr" })).toBeEnabled();
    expect(panel.getByRole("button", { name: "commit" })).toBeDisabled();
  });

  it("a javascript: PR url is not rendered as a link", async () => {
    standard({ workspace: { branch: "b", base: null, worktree: "/w", worktreeLabel: "w", host: "h", dirty: 1, pr: { number: 1, state: "open", url: "javascript:alert(1)" } } });
    await mount(`/p/${KEY}/tasks/t-1`);
    await userEvent.click(await screen.findByRole("tab", { name: "WORKSPC" }));
    await screen.findByText("1 dirty");
    expect(screen.queryByRole("link", { name: /PR #1/ })).toBeNull();
  });

  it("commit: inline form, Enter submits workspace.commit {id, message}, toasts the short sha; Esc cancels", async () => {
    const rpc = standard({}, { "workspace.commit": () => ({ sha: "0123456789abcdef", report: "" }) });
    const user = userEvent.setup();
    await mount(`/p/${KEY}/tasks/t-1`);
    await userEvent.click(await screen.findByRole("tab", { name: "WORKSPC" }));
    await screen.findByText("2 dirty");
    const panel = within(document.getElementById("rpanel-workspace")!);
    await user.click(await panel.findByRole("button", { name: "commit" }));
    const field = screen.getByPlaceholderText(/commit message/);
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute("maxlength", "4000");
    await user.keyboard("{Escape}");
    expect(screen.queryByPlaceholderText(/commit message/)).toBeNull();
    await user.click(panel.getByRole("button", { name: "commit" }));
    await user.type(screen.getByPlaceholderText(/commit message/), "wip: blue{Enter}");
    await waitFor(() => expect(rpc.of("workspace.commit")).toHaveLength(1));
    expect(rpc.of("workspace.commit")[0]).toMatchObject({ params: { id: "t-1", message: "wip: blue" }, project: KEY });
    expect(await screen.findByText("✓ committed 0123456 on t-1")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/commit message/)).toBeNull();
  });

  it("a commit failure toasts and keeps the draft", async () => {
    standard({}, { "workspace.commit": () => { throw new Error("commit message is empty"); } });
    const user = userEvent.setup();
    await mount(`/p/${KEY}/tasks/t-1`);
    await userEvent.click(await screen.findByRole("tab", { name: "WORKSPC" }));
    await screen.findByText("2 dirty");
    await user.click(within(document.getElementById("rpanel-workspace")!).getByRole("button", { name: "commit" }));
    await user.type(screen.getByPlaceholderText(/commit message/), "x{Enter}");
    const toast = await screen.findByTestId("toast");
    expect(toast).toHaveAttribute("data-variant", "error");
    expect(screen.getByPlaceholderText(/commit message/)).toHaveValue("x");
  });

  it("open pr calls workspace.pr {id} and toasts the number, state and url", async () => {
    const rpc = standard({}, { "workspace.pr": () => ({ op: "created", pr: { number: 9, state: "open", url: "https://example.test/pr/9" } }) });
    const user = userEvent.setup();
    await mount(`/p/${KEY}/tasks/t-1`);
    await userEvent.click(await screen.findByRole("tab", { name: "WORKSPC" }));
    await screen.findByText("2 dirty");
    await user.click(within(document.getElementById("rpanel-workspace")!).getByRole("button", { name: "open pr" }));
    await waitFor(() => expect(rpc.of("workspace.pr")).toHaveLength(1));
    expect(rpc.of("workspace.pr")[0]).toMatchObject({ params: { id: "t-1" }, project: KEY });
    expect(await screen.findByText("✓ PR #9 open — https://example.test/pr/9")).toBeInTheDocument();
  });
});
