import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EvidenceView } from "../src/review/evidence-view";
import { FileView } from "../src/review/file-view";
import { useToasts } from "../src/store/toast";
const lastToast = () => useToasts.getState().items.at(-1);
import { payload, stubRpc, thread, threadList, withClient } from "./helpers";

vi.mock("@pierre/diffs/react", () => import("./pierre-stub"));
vi.mock("@pierre/diffs/edit", () => ({ Editor: class {} }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

afterEach(() => { vi.unstubAllGlobals(); useToasts.setState({ items: [] }); });

const handlers = (over: Record<string, (p: Record<string, unknown>) => unknown> = {}) => ({
  "board.get": () => ({ actor: "yuri", issues: [] }),
  "review.get": () => payload(),
  "review.thread.list": () => threadList([]),
  "review.thread.create": () => ({}),
  "review.send": () => ({ sent: [], counts: {} }),
  ...over,
});

describe("file view: CODE", () => {
  it("reads the file, shows the menu, mode pill and counts; a line click drafts a comment on that line (side new)", async () => {
    const rpc = stubRpc(handlers({ "review.file.read": () => ({ contents: "one\ntwo\nthree\n" }) }));
    withClient(<FileView project="p-1" issueId="tk-1" path="src/b.ts" />);
    expect(screen.getByText("loading src/b.ts…")).toBeInTheDocument();
    expect(await screen.findByTestId("code-file")).toHaveAttribute("data-file", "src/b.ts");
    expect(rpc.of("review.file.read")[0]).toMatchObject({ project: "p-1", params: { id: "tk-1", path: "src/b.ts" } });
    expect(rpc.of("review.file.read")[0]?.params).not.toHaveProperty("render");
    expect(screen.getByText("tk-1/src/b.ts")).toBeInTheDocument();
    expect(screen.getByTestId("file-mode")).toHaveTextContent("CODE");
    expect(screen.getByTestId("file-counts")).toHaveTextContent("0 open · 0 ✓");
    expect(screen.getByText(/no comments on this file/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "code line 3" }));
    expect(screen.getByText("new · line 3")).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox"), "check");
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(rpc.of("review.thread.create")[0]?.params).toEqual({ id: "tk-1", filePath: "src/b.ts", body: "check", line: 3, side: "new" }));
  });

  it("threads on the file show as line cards and in the side panel sorted by line; counts follow", async () => {
    stubRpc(handlers({
      "review.file.read": () => ({ contents: "x" }),
      "review.thread.list": () => threadList([thread({ id: "late", filePath: "src/b.ts", line: 9 }), thread({ id: "early", filePath: "src/b.ts", line: 2, status: "resolved", resolved: true }), thread({ id: "other", filePath: "a.txt" })]),
    }));
    withClient(<FileView project="p" issueId="tk-1" path="src/b.ts" />);
    const panel = await screen.findByRole("complementary", { name: "comments" });
    await waitFor(() => expect(within(panel).getAllByTestId("thread-card")).toHaveLength(2));
    expect(within(panel).getAllByTestId("thread-card").map((c) => c.getAttribute("data-thread"))).toEqual(["early", "late"]);
    expect(screen.getByTestId("file-counts")).toHaveTextContent("1 open · 1 ✓");
  });

  it("＋ comment on file drafts a whole-file comment in the panel", async () => {
    const rpc = stubRpc(handlers({ "review.file.read": () => ({ contents: "x" }) }));
    withClient(<FileView project="p" issueId="tk-1" path="src/b.ts" />);
    await userEvent.click(await screen.findByRole("button", { name: "＋ comment on file" }));
    expect(within(screen.getByRole("complementary")).getByTestId("draft-card")).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox"), "whole");
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(rpc.of("review.thread.create")[0]?.params).toEqual({ id: "tk-1", filePath: "src/b.ts", body: "whole" }));
  });

  it("a missing file says so and retries; other failures show their message", async () => {
    let fail = true;
    stubRpc(handlers({ "review.file.read": () => { if (fail) throw { kind: "missing", message: "gone" }; return { contents: "x" }; } }));
    withClient(<FileView project="p" issueId="tk-1" path="nope.ts" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("file not in the worktree: nope.ts");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "retry" }));
    expect(await screen.findByTestId("code-file")).toBeInTheDocument();
  });
});

describe("file view: DOC", () => {
  const blocks = [
    { line: 1, endLine: 1, html: "<h1>Title</h1>" },
    { line: 3, endLine: 5, html: "<p>para</p>" },
    { line: 7, endLine: 7, html: "<p>last</p>" },
  ];
  const doc = (threads: ReturnType<typeof thread>[] = []) => stubRpc(handlers({
    "review.file.read": () => ({ contents: "# Title\n\npara\n", blocks }),
    "review.thread.list": () => threadList(threads),
  }));

  it("asks for the doc render, shows server HTML per block with a gutter ＋ and the DOC pill", async () => {
    const rpc = doc();
    withClient(<FileView project="p" issueId="tk-1" path="docs/README.md" />);
    expect(await screen.findByRole("heading", { name: "Title" })).toBeInTheDocument();
    expect(rpc.of("review.file.read")[0]?.params).toMatchObject({ path: "docs/README.md", render: "doc" });
    expect(screen.getByTestId("file-mode")).toHaveTextContent("DOC");
    expect(screen.getByRole("button", { name: "comment on line 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "comment on lines 3–5" })).toBeInTheDocument();
    expect(screen.getByText(/no comments on this doc/)).toBeInTheDocument();
    expect(screen.getByTestId("doc-hint")).toHaveTextContent("selection → lines 1–1");
    expect(screen.queryByTestId("code-file")).toBeNull();
  });

  it("the gutter ＋ drafts line..endLine, the hint follows, and the post carries endLine", async () => {
    const rpc = doc();
    withClient(<FileView project="p" issueId="tk-1" path="R.md" />);
    await userEvent.click(await screen.findByRole("button", { name: "comment on lines 3–5" }));
    expect(screen.getByText("new · lines 3–5")).toBeInTheDocument();
    expect(screen.getByTestId("doc-hint")).toHaveTextContent("selection → lines 3–5");
    expect(screen.getByPlaceholderText("Comment on this block…")).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox"), "this block");
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(rpc.of("review.thread.create")[0]?.params).toEqual({ id: "tk-1", filePath: "R.md", body: "this block", line: 3, side: "new", endLine: 5 }));
  });

  it("a thread sits under the first block its range overlaps, else the last block before it", async () => {
    doc([thread({ id: "in", filePath: "R.md", line: 4, endLine: 4 }), thread({ id: "gap", filePath: "R.md", line: 6 })]);
    withClient(<FileView project="p" issueId="tk-1" path="R.md" />);
    await screen.findByRole("heading", { name: "Title" });
    await waitFor(() => expect(document.querySelectorAll("[data-testid=thread-card]").length).toBeGreaterThan(0));
    const owner = (id: string) => document.querySelector(`[data-thread="${id}"]`)!.closest("[data-line]")!.getAttribute("data-line");
    expect(owner("in")).toBe("3");
    expect(owner("gap")).toBe("3");
  });

  it("an empty document says so", async () => {
    stubRpc(handlers({ "review.file.read": () => ({ contents: "", blocks: [] }) }));
    withClient(<FileView project="p" issueId="tk-1" path="E.md" />);
    expect(await screen.findByText("empty document")).toBeInTheDocument();
  });
});

describe("evidence view", () => {
  it("shows the image through <img> at the blob URL, and a persistent composer posts {evidenceId, body}", async () => {
    const rpc = stubRpc(handlers({ "review.thread.list": () => threadList([thread({ id: "e1", filePath: "evidence:ev-aaaaaa", evidenceId: "ev-aaaaaa", line: undefined }), thread({ id: "x", filePath: "a.txt" })]) }));
    withClient(<EvidenceView project="p-1" issueId="tk-1" evidenceId="ev-aaaaaa" />);
    const img = await screen.findByRole("img", { name: "one.png" });
    expect(img).toHaveAttribute("src", "/api/issue/tk-1/blob/ev-aaaaaa?project=p-1");
    expect(screen.getByText("evidence:ev-aaaaaa · one.png · image/png")).toBeInTheDocument();
    expect(screen.getByTestId("file-mode")).toHaveTextContent("EVIDENCE");
    await waitFor(() => expect(screen.getAllByTestId("thread-card")).toHaveLength(1));
    const box = screen.getByPlaceholderText("comment on the evidence…");
    await userEvent.click(img);
    expect(box).toHaveFocus();
    expect(screen.queryByRole("button", { name: "cancel" })).toBeNull();
    await userEvent.type(box, "looks right");
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(rpc.of("review.thread.create")[0]?.params).toEqual({ id: "tk-1", evidenceId: "ev-aaaaaa", body: "looks right" }));
  });

  it("an unknown evidence id says so; a non-image is a chip, never an <img>", async () => {
    stubRpc(handlers({ "review.get": () => payload({ evidence: [{ id: "ev-cccccc", name: "log.txt", mime: "text/plain", kind: null }] }) }));
    const first = withClient(<EvidenceView project="p" issueId="tk-1" evidenceId="ev-nope00" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("evidence not found: ev-nope00");
    first.unmount();
    withClient(<EvidenceView project="p" issueId="tk-1" evidenceId="ev-cccccc" />);
    expect(await screen.findByText("log.txt · text/plain")).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
  });
});

