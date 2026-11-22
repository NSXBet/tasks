import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { payload, threadList } from "./helpers";
import { KEY, board, fakeRpc, issue, mount, reviewable, taskview } from "./task-helpers";

vi.mock("@pierre/diffs/react", () => import("./pierre-stub"));
vi.mock("@pierre/diffs/edit", () => ({ Editor: class {} }));

afterEach(() => vi.unstubAllGlobals());

const row = (id: string, location: string, over: Record<string, unknown> = {}) => ({ id, author: "yuri", first: `first line ${id}`, location, filePath: null, status: "open", ...over });

const standard = (view: Record<string, unknown> = {}, extra: Record<string, (p: Record<string, unknown>, project: string) => unknown> = {}) =>
  fakeRpc({
    "board.get": () => board([reviewable("t-1"), reviewable("t-2")]),
    "review.taskview": () => taskview(view),
    "review.thread.create": () => ({ id: "th-1" }),
    ...extra,
  });

describe("main tabs", () => {
  it("renders EVIDENCE · n, DIFF · N files, COMMENTS · n as links; Evidence is the default and selected", async () => {
    standard({ changes: [{ kind: "dir", depth: 0, name: "src/", path: "src", status: null, needsReview: true }, { kind: "file", depth: 1, name: "a.ts", path: "src/a.ts", status: "M", needsReview: true }], comments: { counts: { label: "1 open · 0 ✓" }, rows: [row("c1", "src/a.ts:3", { filePath: "src/a.ts" })] } });
    await mount(`/p/${KEY}/tasks/t-1?review=t-1,t-2`);
    const tabs = await screen.findByRole("tablist", { name: "task main" });
    expect(await within(tabs).findByRole("tab", { name: "EVIDENCE · 2" })).toHaveAttribute("aria-selected", "true");
    expect(await within(tabs).findByRole("tab", { name: "DIFF · 1 file" })).toHaveAttribute("href", expect.stringContaining("tab=diff"));
    const comments = within(tabs).getByRole("tab", { name: "COMMENTS · 1" });
    expect(comments.getAttribute("href")).toContain("tab=comments");
    expect(comments.getAttribute("href")).toContain("review=t-1");
    expect(within(tabs).getByRole("tab", { name: "EVIDENCE · 2" }).getAttribute("href")).not.toContain("tab=");
  });

  it("flags zero evidence with ⚠ and the attach hint (role=status)", async () => {
    fakeRpc({ "board.get": () => board([issue("t-1")]), "review.taskview": () => taskview({ evidence: [] }) });
    await mount(`/p/${KEY}/tasks/t-1`);
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("⚠ no evidence on this task");
    expect(status).toHaveTextContent("tk attach t-1 --evidence <file> --kind mock|before|after");
    expect(screen.getByRole("tab", { name: /EVIDENCE · 0/ })).toHaveTextContent("⚠");
  });

  it("the Diff tab mounts the embedded diff review at its named mount point", async () => {
    standard({}, { "review.get": () => payload(), "review.thread.list": () => threadList([]) });
    await mount(`/p/${KEY}/tasks/t-1?tab=diff`);
    const mountPoint = await waitFor(() => { const el = document.querySelector("[data-mount=task-diff-tab]"); expect(el).not.toBeNull(); return el!; });
    expect(await within(mountPoint as HTMLElement).findByTestId("file-diff")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /DIFF/ })).toHaveAttribute("aria-selected", "true");
  });

  it("the Diff tab on an unreviewable task explains what is missing", async () => {
    fakeRpc({ "board.get": () => board([issue("t-1")]), "review.taskview": () => taskview({ evidence: [] }) });
    await mount(`/p/${KEY}/tasks/t-1?tab=diff`);
    expect(await screen.findByText(/no changes to review yet on t-1/)).toBeInTheDocument();
  });
});

describe("Evidence tab", () => {
  it("shows the big image through <img> from the blob URL and a thumbnail strip with position", async () => {
    standard();
    await mount(`/p/${KEY}/tasks/t-1`);
    const img = (await screen.findByAltText("before.png")) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(`/api/issue/t-1/blob/ev-aaaaaa?project=${KEY}`);
    expect(screen.getByTestId("ev-pos")).toHaveTextContent("1 / 2");
    const thumbs = document.querySelectorAll("[data-ev-pick]");
    expect(thumbs).toHaveLength(2);
    expect(thumbs[1]!.getAttribute("href")).toContain("evidence=ev-bbbbbb");
    expect(thumbs[0]).toHaveAttribute("aria-current", "true");
    expect(screen.getAllByText("before").length).toBeGreaterThan(0);
  });

  it("picks with ?evidence= in place (no history entry), via thumbnail and via h / l with wraparound", async () => {
    standard();
    const user = userEvent.setup();
    const { router, history } = await mount(`/p/${KEY}/tasks/t-1`);
    await screen.findByAltText("before.png");
    const before = history.length;
    await user.click(document.querySelectorAll("[data-ev-pick]")[1] as HTMLElement);
    expect(await screen.findByAltText("after.png")).toBeInTheDocument();
    expect(router.state.location.search).toMatchObject({ evidence: "ev-bbbbbb" });
    expect(history.length).toBe(before);
    await user.keyboard("l");
    expect(await screen.findByAltText("before.png")).toBeInTheDocument();
    await user.keyboard("h");
    expect(await screen.findByAltText("after.png")).toBeInTheDocument();
    expect(screen.getByTestId("ev-pos")).toHaveTextContent("2 / 2");
  });

  it("h / l do nothing on the Comments tab", async () => {
    standard();
    const user = userEvent.setup();
    const { router } = await mount(`/p/${KEY}/tasks/t-1?tab=comments`);
    await screen.findByText(/no review comments yet/);
    await user.keyboard("l");
    expect(router.state.location.search).not.toHaveProperty("evidence");
  });

  it("a non-image evidence is a file link opening in a new tab with noopener", async () => {
    fakeRpc({
      "board.get": () => board([reviewable("t-1")]),
      "review.taskview": () => taskview({ evidence: [{ id: "ev-aaaaaa", name: "run.log", mime: "text/plain", kind: null }] }),
    });
    await mount(`/p/${KEY}/tasks/t-1`);
    const link = await screen.findByRole("link", { name: /run\.log · text\/plain/ });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener");
    expect(document.getElementById("evImage")).toBeNull();
    expect(screen.queryByRole("button", { name: /zoom/ })).toBeNull();
  });

  it("falls back to the board's blob attachments until the task view loads", async () => {
    fakeRpc({ "board.get": () => board([reviewable("t-1")]), "review.taskview": () => { throw new Error("slow"); } });
    await mount(`/p/${KEY}/tasks/t-1`);
    expect(await screen.findByAltText("before.png")).toBeInTheDocument();
    expect(screen.getByTestId("ev-pos")).toHaveTextContent("1 / 2");
  });

  it("lists the threads on the current evidence with an open-toned count, linking to the evidence view", async () => {
    standard({ comments: { counts: { label: "" }, rows: [row("c1", "evidence:ev-aaaaaa"), row("c2", "evidence:ev-bbbbbb"), row("c3", "evidence:ev-aaaaaa", { status: "resolved" })] } });
    await mount(`/p/${KEY}/tasks/t-1`);
    const threads = await screen.findByTestId("ev-threads");
    const rows = within(threads).getAllByTestId("thread-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute("href", `/p/${KEY}/tasks/t-1/file?evidence=ev-aaaaaa`);
    expect(screen.getByText(/💬 2/)).toBeInTheDocument();
  });

  it("clicking the image focuses the comment box; Enter sends a review thread {evidenceId, body}, toasts and clears", async () => {
    const rpc = standard();
    const user = userEvent.setup();
    await mount(`/p/${KEY}/tasks/t-1`);
    await user.click(await screen.findByTestId("ev-big"));
    const box = screen.getByLabelText("comment on this evidence");
    expect(box).toHaveFocus();
    expect(box).toHaveAttribute("maxlength", "4000");
    await user.type(box, "looks off{Enter}");
    await waitFor(() => expect(rpc.of("review.thread.create")).toHaveLength(1));
    expect(rpc.of("review.thread.create")[0]).toMatchObject({ params: { id: "t-1", evidenceId: "ev-aaaaaa", body: "looks off" }, project: KEY });
    expect(await screen.findByText("commented at evidence:ev-aaaaaa")).toBeInTheDocument();
    await waitFor(() => expect(box).toHaveValue(""));
  });

  it("the Comment button sends too; an empty draft does not; the draft is per image and a failure toasts red keeping the draft", async () => {
    const rpc = standard({}, { "review.thread.create": () => { throw new Error("body is empty"); } });
    const user = userEvent.setup();
    await mount(`/p/${KEY}/tasks/t-1`);
    const box = await screen.findByLabelText("comment on this evidence");
    await user.click(screen.getByRole("button", { name: "Comment" }));
    expect(rpc.of("review.thread.create")).toHaveLength(0);
    await user.type(box, "draft");
    await user.click(screen.getByRole("button", { name: "Comment" }));
    const toast = await screen.findByTestId("toast");
    expect(toast).toHaveAttribute("data-variant", "error");
    expect(toast).toHaveTextContent("body is empty");
    expect(box).toHaveValue("draft");
    await user.click(document.querySelectorAll("[data-ev-pick]")[1] as HTMLElement);
    await waitFor(() => expect(screen.getByLabelText("comment on this evidence")).toHaveValue(""));
  });
});

describe("Comments tab", () => {
  it("lists comments with avatar, glyph, first line and location; file rows link to the file view, evidence rows to the Evidence tab", async () => {
    standard({ comments: { counts: { label: "2 open · 1 ✓" }, rows: [row("c1", "src/a.ts:3", { filePath: "src/a.ts", status: "sent" }), row("c2", "evidence:ev-bbbbbb", { status: "resolved" }), row("c3", "src/b.ts (file)", { filePath: "src/b.ts", status: "dismissed", author: "" })] } });
    await mount(`/p/${KEY}/tasks/t-1?tab=comments&review=t-1,t-2`);
    const section = await screen.findByRole("heading", { name: /COMMENTS · 3/ });
    expect(section).toHaveTextContent("2 open · 1 ✓");
    const rows = screen.getAllByTestId("thread-row");
    expect(rows[0]).toHaveAttribute("href", `/p/${KEY}/tasks/t-1/file?path=src%2Fa.ts`);
    expect(rows[0]).toHaveTextContent("↗");
    expect(rows[0]).toHaveTextContent("→ src/a.ts:3");
    expect(rows[1]!.getAttribute("href")).toContain("evidence=ev-bbbbbb");
    expect(rows[1]!.getAttribute("href")).toContain("review=t-1");
    expect(rows[1]).toHaveTextContent("✓");
    expect(rows[2]).toHaveTextContent("⊘");
    expect(rows[2]).toHaveTextContent("?");
    expect(screen.getByText(/one comments store/)).toBeInTheDocument();
    expect(document.querySelector("#tComments input, #tComments textarea")).toBeNull();
  });

  it("empty and load states", async () => {
    standard();
    await mount(`/p/${KEY}/tasks/t-1?tab=comments`);
    expect(await screen.findByText("no review comments yet")).toBeInTheDocument();
  });

  it("a load error is shown in place of the list", async () => {
    fakeRpc({ "board.get": () => board([reviewable("t-1")]), "review.taskview": () => { throw new Error("git exploded"); } });
    await mount(`/p/${KEY}/tasks/t-1?tab=comments`);
    expect((await screen.findAllByText("git exploded")).length).toBeGreaterThan(0);
    expect(document.querySelector("#tComments")).toBeNull();
  });
});

describe("task view keys", () => {
  it("t cycles evidence → diff → comments → evidence, keeping the bundle", async () => {
    standard();
    const user = userEvent.setup();
    const { router } = await mount(`/p/${KEY}/tasks/t-1?review=t-1,t-2`);
    await screen.findByAltText("before.png");
    await user.keyboard("t");
    await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: "diff", review: "t-1,t-2" }));
    await user.keyboard("t");
    await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: "comments" }));
    await user.keyboard("t");
    await waitFor(() => expect(router.state.location.search).not.toHaveProperty("tab"));
  });

  it("[ and ] walk the shown list with wraparound, but not on the Diff tab", async () => {
    standard();
    const user = userEvent.setup();
    const { router } = await mount(`/p/${KEY}/tasks/t-1?review=t-1,t-2`);
    await screen.findByAltText("before.png");
    await user.keyboard("]");
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${KEY}/tasks/t-2`));
    await user.keyboard("]");
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${KEY}/tasks/t-1`));
    await user.keyboard("[[");
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${KEY}/tasks/t-2`));
    await router.navigate({ to: "/p/$key/tasks/$id", params: { key: KEY, id: "t-2" }, search: { tab: "diff" } });
    await user.keyboard("]");
    expect(router.state.location.pathname).toBe(`/p/${KEY}/tasks/t-2`);
  });

  it("keys are ignored while typing, with modifiers, and Esc blurs a field", async () => {
    standard();
    const user = userEvent.setup();
    const { router } = await mount(`/p/${KEY}/tasks/t-1`);
    const box = await screen.findByLabelText("comment on this evidence");
    await user.click(box);
    await user.keyboard("tl]");
    expect(box).toHaveValue("tl]");
    expect(router.state.location.search).not.toHaveProperty("tab");
    await user.keyboard("{Escape}");
    expect(box).not.toHaveFocus();
    fireEvent.keyDown(document.body, { key: "t", ctrlKey: true });
    expect(router.state.location.search).not.toHaveProperty("tab");
  });
});
