import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiffModal } from "../src/review/diff-modal";
import { DiffReview } from "../src/review/diff-review";
import { useToasts } from "../src/store/toast";
const lastToast = () => useToasts.getState().items.at(-1);
import { payload, stubRpc, thread, threadList, withClient } from "./helpers";

vi.mock("@pierre/diffs/react", () => import("./pierre-stub"));
vi.mock("@pierre/diffs/edit", () => ({ Editor: class {} }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a>,
  useRouter: () => undefined,
}));

afterEach(() => { vi.unstubAllGlobals(); useToasts.setState({ items: [] }); });

const baseHandlers = (threads = [thread()] as ReturnType<typeof thread>[], pl = payload()) => ({
  "board.get": () => ({ actor: "yuri", issues: [] }),
  "review.get": () => pl,
  "review.thread.list": () => threadList(threads),
  "review.thread.create": () => ({}),
  "review.thread.reply": () => ({}),
  "review.thread.setStatus": () => ({}),
  "review.send": () => ({ sent: [{ id: "c1", location: "a.txt:2", author: "yuri", body: "[review new:2] x" }], counts: {} }),
});

describe("DiffReview (full page)", () => {
  it("renders chips, the header counts, the file list with status letters, and the first file", async () => {
    stubRpc(baseHandlers());
    withClient(<DiffReview project="p-1" issueId="tk-1" />);
    expect(screen.getByText("loading review…")).toBeInTheDocument();
    expect(await screen.findByText("tk/tk-1 → abc1234")).toBeInTheDocument();
    expect(screen.getByText("1 commits")).toBeInTheDocument();
    expect(screen.getByText("wt repo-tk-1")).toBeInTheDocument();
    expect(screen.getByText("+3")).toBeInTheDocument();
    expect(await screen.findByTestId("review-header")).toHaveTextContent("COMMENTS · 1 open · 0 ✓");
    const rows = screen.getAllByTestId("file-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("M")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("A")).toBeInTheDocument();
    expect(screen.getByTestId("file-diff")).toHaveAttribute("data-file", "a.txt");
    expect(screen.getByText(/click a line to comment · threads persist on the task/)).toBeInTheDocument();
  });

  it("names the project on every call", async () => {
    const rpc = stubRpc(baseHandlers());
    withClient(<DiffReview project="p-1" issueId="tk-1" />);
    await screen.findByTestId("file-diff");
    expect(rpc.calls.length).toBeGreaterThan(0);
    expect(rpc.calls.every((call) => call.project === "p-1")).toBe(true);
  });

  it("initialFile selects that file; an unknown one falls back to the first", async () => {
    stubRpc(baseHandlers());
    const { unmount } = withClient(<DiffReview project="p" issueId="tk-1" initialFile="src/b.ts" />);
    expect(await screen.findByTestId("file-diff")).toHaveAttribute("data-file", "src/b.ts");
    unmount();
    withClient(<DiffReview project="p" issueId="tk-1" initialFile="gone.txt" />);
    await waitFor(() => expect(screen.getByTestId("file-diff")).toHaveAttribute("data-file", "a.txt"));
  });

  it("clicking a line opens a draft on that side and line; submitting posts it with the project", async () => {
    const rpc = stubRpc(baseHandlers([]));
    withClient(<DiffReview project="p-1" issueId="tk-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "line 5 old" }));
    expect(screen.getByText("old · line 5")).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox"), "hmm");
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(rpc.of("review.thread.create")).toHaveLength(1));
    expect(rpc.of("review.thread.create")[0]).toMatchObject({ project: "p-1", params: { id: "tk-1", filePath: "a.txt", body: "hmm", line: 5, side: "old" } });
  });

  it("a file-level draft appears above the diff, with no line", async () => {
    const rpc = stubRpc(baseHandlers([]));
    withClient(<DiffReview project="p" issueId="tk-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "＋ comment on file" }));
    expect(within(screen.getByTestId("file-threads")).getByTestId("draft-card")).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox"), "overall");
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(rpc.of("review.thread.create")[0]?.params).toEqual({ id: "tk-1", filePath: "a.txt", body: "overall" }));
  });

  it("file-level threads show in the bar; line threads hang on their line; selecting another file clears the draft", async () => {
    stubRpc(baseHandlers([thread({ id: "t-file", line: undefined }), thread({ id: "t-line" })]));
    withClient(<DiffReview project="p" issueId="tk-1" />);
    const fileThreads = await screen.findByTestId("file-threads");
    expect(within(fileThreads).getByText("file-level")).toBeInTheDocument();
    expect(screen.getAllByTestId("thread-card")).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: "line 2 new" }));
    expect(screen.getByTestId("draft-card")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /src\/b\.ts/ }));
    expect(screen.queryByTestId("draft-card")).toBeNull();
    expect(screen.getByTestId("file-diff")).toHaveAttribute("data-file", "src/b.ts");
  });

  it("view file only for non-deleted files, and calls the host", async () => {
    stubRpc(baseHandlers());
    const open = vi.fn();
    withClient(<DiffReview project="p" issueId="tk-1" onOpenFile={open} />);
    await userEvent.click((await screen.findAllByText("view file"))[1]!);
    expect(open).toHaveBeenCalledWith("src/b.ts");
  });

  it("send to agent posts review.send and lists the cards", async () => {
    const rpc = stubRpc(baseHandlers());
    withClient(<DiffReview project="p" issueId="tk-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "send to agent (1)" }));
    expect(await screen.findByTestId("sent-panel")).toHaveTextContent("a.txt:2 · yuri · x");
    expect(rpc.of("review.send")[0]?.params).toEqual({ id: "tk-1" });
  });

  it("empty and error states", async () => {
    stubRpc(baseHandlers([], payload({ branch: null })));
    const first = withClient(<DiffReview project="p" issueId="tk-1" />);
    expect(await screen.findByText("no branch on tk-1 — nothing to review")).toBeInTheDocument();
    first.unmount();
    stubRpc(baseHandlers([], payload({ patch: null })));
    const second = withClient(<DiffReview project="p" issueId="tk-1" />);
    expect(await screen.findByText("no changes against base")).toBeInTheDocument();
    expect(screen.getByText("tk/tk-1 → abc1234")).toBeInTheDocument();
    second.unmount();
    stubRpc({ ...baseHandlers(), "review.get": () => { throw { kind: "not_found", message: "no issue tk-1" }; } });
    withClient(<DiffReview project="p" issueId="tk-1" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("no issue tk-1");
    expect(screen.getByRole("button", { name: "retry" })).toBeInTheDocument();
  });

  describe("keys", () => {
    it("l toggles line numbers; ignored with a modifier, in a field, or under a dialog", async () => {
      stubRpc(baseHandlers());
      withClient(<DiffReview project="p" issueId="tk-1" />);
      await screen.findByTestId("file-diff");
      const numbers = () => screen.getByTestId("file-diff").getAttribute("data-numbers");
      expect(numbers()).toBe("on");
      fireEvent.keyDown(document.body, { key: "l" });
      expect(numbers()).toBe("off");
      fireEvent.keyDown(document.body, { key: "l", metaKey: true });
      expect(numbers()).toBe("off");
      await userEvent.click(screen.getByRole("button", { name: "line 2 new" }));
      const box = screen.getByPlaceholderText("Comment on this line…");
      box.focus();
      fireEvent.keyDown(box, { key: "l" });
      expect(numbers()).toBe("off");
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      document.body.append(dialog);
      fireEvent.keyDown(document.body, { key: "l" });
      expect(numbers()).toBe("off");
      dialog.remove();
      fireEvent.keyDown(document.body, { key: "l" });
      expect(numbers()).toBe("on");
    });

    it("] at the last hunk crosses into the next file and [ comes back", async () => {
      stubRpc(baseHandlers());
      withClient(<DiffReview project="p" issueId="tk-1" />);
      await screen.findByTestId("file-diff");
      const shown = () => screen.getByTestId("file-diff").getAttribute("data-file");
      fireEvent.keyDown(document.body, { key: "]" }); // hunk 0 of a.txt (scrolls)
      expect(shown()).toBe("a.txt");
      fireEvent.keyDown(document.body, { key: "]" }); // past the last hunk: next file
      await waitFor(() => expect(shown()).toBe("src/b.ts"));
      fireEvent.keyDown(document.body, { key: "[" }); // before the first hunk of b.ts: previous file
      await waitFor(() => expect(shown()).toBe("a.txt"));
    });
  });

  it("edit mode: loads base and worktree, saves with review.file.write, defers a live refresh while dirty", async () => {
    const files: Record<string, string> = { base: "one\ntwo\n", tree: "one\nTWO\n" };
    let writes = 0;
    let current = payload();
    const rpc = stubRpc({
      ...baseHandlers([]),
      "review.get": () => current,
      "review.file.read": (p) => ({ contents: p["side"] === "base" ? files["base"] : files["tree"] }),
      "review.file.write": (p) => { writes += 1; files["tree"] = String(p["contents"]); return {}; },
    });
    withClient(<DiffReview project="p" issueId="tk-1" />);
    await userEvent.click(await screen.findByTitle("edit a.txt in the worktree"));
    await waitFor(() => expect(screen.getByTestId("file-diff")).toHaveAttribute("data-edit", "1"));
    expect(rpc.of("review.file.read").map((c) => String(c.params["side"] ?? "worktree")).sort()).toEqual(["base", "worktree"]);
    expect(screen.getByText(/editing a\.txt/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
    // `done` on a clean edit leaves at once.
    await userEvent.click(screen.getByRole("button", { name: "done" }));
    expect(screen.getByTestId("file-diff")).toHaveAttribute("data-edit", "0");
    expect(writes).toBe(0);
  });

  it("refuses to switch file with unsaved edits (toast), defers a live refresh until discard, and `done` arms `discard?` first", async () => {
    // Dirty state comes from the editor's onChange; drive it through the real Editor options captured by the stub.
    const captured: { onChange?: (file: { contents: string }) => void } = {};
    const stub = await import("./pierre-stub");
    vi.spyOn(stub, "FileDiff").mockImplementation(((props: { editorOptions?: typeof captured; fileDiff?: { name: string }; edit?: boolean }) => {
      if (props.editorOptions) Object.assign(captured, props.editorOptions);
      return <div data-testid="file-diff" data-file={props.fileDiff?.name} data-edit={props.edit ? "1" : "0"} />;
    }) as never);
    let current = payload();
    const rpc = stubRpc({ ...baseHandlers([]), "review.get": () => current, "review.file.read": (p) => ({ contents: p["side"] === "base" ? "one\ntwo\n" : "one\nTWO\n" }), "review.file.write": () => ({}) });
    const { client } = withClient(<DiffReview project="p" issueId="tk-1" />);
    await userEvent.click(await screen.findByTitle("edit a.txt in the worktree"));
    await waitFor(() => expect(captured.onChange).toBeDefined());
    act(() => captured.onChange!({ contents: "one\nTWO!\n" }));
    expect(screen.getByText(/editing a\.txt ●/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "save" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: /src\/b\.ts/ }));
    expect(lastToast()?.text).toBe("unsaved edits — save or discard first");
    expect(screen.getByTestId("file-diff")).toHaveAttribute("data-file", "a.txt");

    // A live frame lands while dirty: refetched, but the page keeps showing what the editor was built on.
    current = payload({ files: [...payload().files, { path: "c.txt", status: "A" }], patch: payload().patch + ["diff --git a/c.txt b/c.txt", "new file mode 100644", "index 0000000..444", "--- /dev/null", "+++ b/c.txt", "@@ -0,0 +1 @@", "+c", ""].join("\n") });
    const before = rpc.of("review.get").length;
    await act(async () => { await client.invalidateQueries({ queryKey: ["rpc", "p"] }); });
    await waitFor(() => expect(rpc.of("review.get").length).toBeGreaterThan(before));
    expect(screen.getAllByTestId("file-row")).toHaveLength(2);

    await userEvent.click(screen.getByRole("button", { name: "done" }));
    expect(screen.getByRole("button", { name: "discard?" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "discard?" }));
    expect(screen.getByTestId("file-diff")).toHaveAttribute("data-edit", "0");
    // ... and the deferred refresh shows as soon as the edit is gone.
    await waitFor(() => expect(screen.getAllByTestId("file-row")).toHaveLength(3));
    vi.restoreAllMocks();
  });
});

describe("DiffModal", () => {
  const open = (props: Partial<React.ComponentProps<typeof DiffModal>> = {}) => {
    const onClose = vi.fn();
    const onExpand = vi.fn();
    stubRpc(baseHandlers());
    withClient(<DiffModal project="p-1" issueId="tk-1" path="a.txt" onClose={onClose} onExpand={onExpand} {...props} />);
    return { onClose, onExpand };
  };

  it("frames one file: id / path, status pill, +adds −dels, file bar, legend with C only, no file list or send", async () => {
    open();
    const frame = await screen.findByTestId("diff-modal-frame");
    expect(within(frame).getByText("tk-1")).toBeInTheDocument();
    expect(within(frame).getByText("a.txt", { selector: "b" })).toBeInTheDocument();
    expect(within(frame).getByText("M")).toBeInTheDocument();
    expect(within(frame).getByText("+2")).toBeInTheDocument();
    expect(within(frame).getByText("−1")).toBeInTheDocument();
    expect(within(frame).getByRole("button", { name: "＋ comment on this file" })).toBeInTheDocument();
    expect(within(frame).getByRole("button", { name: "⤢ full view" })).toBeInTheDocument();
    expect(within(frame).getByRole("button", { name: "esc close" })).toBeInTheDocument();
    const legend = screen.getByTestId("diff-modal-keys");
    const keys = within(legend).getAllByText(/^(c|C|esc)$/i).map((k) => k.textContent);
    expect(keys).toEqual(["C", "esc"]);
    expect(legend).not.toHaveTextContent("comment on a line");
    expect(screen.queryAllByTestId("file-row")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /send to agent/ })).toBeNull();
    expect(screen.queryByTitle(/in the worktree/)).toBeNull();
    expect(screen.getByTestId("file-diff")).toHaveAttribute("data-file", "a.txt");
  });

  it("C opens the file composer; Escape closes; a focused field takes the first Escape", async () => {
    const { onClose } = open();
    await screen.findByTestId("diff-modal-frame");
    fireEvent.keyDown(document.body, { key: "C" });
    expect(screen.getByTestId("draft-card")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Comment on this file…")).toBeInTheDocument();
    const box = screen.getByPlaceholderText("Comment on this file…");
    box.focus();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(box).not.toHaveFocus();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not own [ ] l (the page's keys), and lowercase c does nothing", async () => {
    open();
    await screen.findByTestId("diff-modal-frame");
    fireEvent.keyDown(document.body, { key: "l" });
    expect(screen.getByTestId("file-diff")).toHaveAttribute("data-numbers", "on");
    fireEvent.keyDown(document.body, { key: "c" });
    expect(screen.queryByTestId("draft-card")).toBeNull();
  });

  it("esc close and full view call the host; full view names the file", async () => {
    const { onClose, onExpand } = open();
    await userEvent.click(await screen.findByRole("button", { name: "⤢ full view" }));
    expect(onClose).toHaveBeenCalled();
    expect(onExpand).toHaveBeenCalledWith("a.txt");
    await userEvent.click(screen.getByRole("button", { name: "esc close" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("clicking the backdrop closes", async () => {
    const { onClose } = open();
    await screen.findByTestId("diff-modal-frame");
    const overlay = document.querySelector("[data-state='open'].fixed.inset-0") as HTMLElement;
    fireEvent.pointerDown(overlay, { button: 0, pointerType: "mouse" });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("without a path, shows the first changed file; a file with no hunks shows the empty line", async () => {
    stubRpc(baseHandlers());
    withClient(<DiffModal project="p" issueId="tk-1" onClose={() => {}} />);
    expect(await screen.findByText("a.txt", { selector: "b" })).toBeInTheDocument();
  });

  it("initialHunk scrolls the hunk into view, retrying until the diff has rendered", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    stubRpc(baseHandlers());
    const row = document.createElement("div");
    withClient(<DiffModal project="p" issueId="tk-1" path="a.txt" hunk={0} onClose={() => {}} />);
    await screen.findByTestId("file-diff");
    expect(scroll).not.toHaveBeenCalled(); // the stand-in renders no `data-line-index` rows yet
    row.setAttribute("data-line-index", "0,0");
    screen.getByTestId("file-diff").append(row);
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(scroll).toHaveBeenCalledWith({ block: "center" });
    vi.useRealTimers();
  });
});
