import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ReviewHeader, DraftCard, SentPanel, ThreadCard, useSendToAgent } from "../src/review/threads";
import { useToasts } from "../src/store/toast";
const lastToast = () => useToasts.getState().items.at(-1);
import type { ReviewThreadApi } from "../src/review/data";
import { thread, threadList } from "./helpers";

const makeApi = (over: Partial<ReviewThreadApi> = {}): ReviewThreadApi => ({
  create: vi.fn(async () => ({})),
  reply: vi.fn(async () => ({})),
  editComment: vi.fn(async () => ({})),
  setStatus: vi.fn(async () => ({})),
  send: vi.fn(async () => ({ sent: [], counts: threadList([]).counts })),
  ...over,
});

describe("ThreadCard", () => {
  it("offers done + remove on an open thread and posts the status; sent is never a target", async () => {
    const api = makeApi();
    render(<ThreadCard thread={thread() as never} actor="yuri" api={api} />);
    expect(screen.getByText("open")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "✓ done" }));
    expect(api.setStatus).toHaveBeenCalledWith("th-1", "resolved");
    await userEvent.click(screen.getByRole("button", { name: "✕ remove" }));
    expect(api.setStatus).toHaveBeenCalledWith("th-1", "dismissed");
    expect(screen.queryByRole("button", { name: /reopen/ })).toBeNull();
  });

  it("a resolved or dismissed thread offers reopen; a sent one shows its badge and the live controls", async () => {
    const api = makeApi();
    const { rerender } = render(<ThreadCard thread={thread({ status: "resolved", resolved: true }) as never} actor="yuri" api={api} />);
    expect(screen.getByText("✓ resolved")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "↺ reopen" }));
    expect(api.setStatus).toHaveBeenCalledWith("th-1", "open");
    rerender(<ThreadCard thread={thread({ status: "dismissed" }) as never} actor="yuri" api={api} />);
    expect(screen.getByText("✕ dismissed")).toBeInTheDocument();
    rerender(<ThreadCard thread={thread({ status: "sent" }) as never} actor="yuri" api={api} />);
    expect(screen.getByText("→ sent")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "✓ done" })).toBeInTheDocument();
  });

  it("shows the location chip variants and strips the [review …] prefix; marks my own comments", () => {
    const { rerender } = render(<ThreadCard thread={thread() as never} actor="yuri" api={makeApi()} />);
    expect(screen.getByText("new · line 2")).toBeInTheDocument();
    expect(screen.getByText("rename this")).toBeInTheDocument();
    expect(screen.getByText("you")).toBeInTheDocument();
    rerender(<ThreadCard thread={thread({ side: "old", line: 3, endLine: 6 }) as never} actor="someone" api={makeApi()} />);
    expect(screen.getByText("old · lines 3–6")).toBeInTheDocument();
    expect(screen.queryByText("you")).toBeNull();
    rerender(<ThreadCard thread={thread({ line: undefined }) as never} actor="x" api={makeApi()} />);
    expect(screen.getByText("file-level")).toBeInTheDocument();
    rerender(<ThreadCard thread={thread({ evidenceId: "ev-aaaaaa", line: undefined }) as never} actor="x" api={makeApi()} />);
    expect(screen.getByText("evidence:ev-aaaaaa")).toBeInTheDocument();
  });

  it("replies with Enter or the button, trims, ignores empty, and clears the input at once", async () => {
    const api = makeApi();
    render(<ThreadCard thread={thread() as never} actor="yuri" api={api} />);
    const input = screen.getByLabelText("reply");
    await userEvent.type(input, "   {Enter}");
    expect(api.reply).not.toHaveBeenCalled();
    await userEvent.type(input, "  fixed it {Enter}");
    expect(api.reply).toHaveBeenCalledWith("th-1", "fixed it");
    expect(input).toHaveValue("");
    await userEvent.type(input, "again");
    await userEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(api.reply).toHaveBeenLastCalledWith("th-1", "again");
  });

  it("edits only my own comment (button or double-click), saves trimmed text, ignores empty, marks edited", async () => {
    const api = makeApi();
    const mine = thread({ comments: [
      { id: "c-1", body: "[review new:2] mine", author: "yuri", createdAt: new Date().toISOString(), editedAt: new Date().toISOString() },
      { id: "c-2", body: "theirs", author: "agent", createdAt: new Date().toISOString() },
    ] });
    render(<ThreadCard thread={mine as never} actor="yuri" api={api} />);
    expect(screen.getByText("· edited")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "edit" })).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "edit" }));
    const box = screen.getByLabelText("edit comment");
    expect(box).toHaveValue("mine");
    await userEvent.clear(box);
    await userEvent.click(screen.getByRole("button", { name: "save" }));
    expect(api.editComment).not.toHaveBeenCalled();
    await userEvent.type(box, " better ");
    await userEvent.click(screen.getByRole("button", { name: "save" }));
    expect(api.editComment).toHaveBeenCalledWith("th-1", "c-1", "better");
    await waitFor(() => expect(screen.queryByLabelText("edit comment")).toBeNull());
    await userEvent.dblClick(screen.getByText("theirs"));
    expect(screen.getByLabelText("edit comment")).toHaveValue("theirs");
  });

  it("a failed action toasts the error instead of replacing the card", async () => {
    const api = makeApi({ setStatus: vi.fn(async () => { throw new Error("boom"); }) });
    render(<ThreadCard thread={thread() as never} actor="yuri" api={api} />);
    await userEvent.click(screen.getByRole("button", { name: "✓ done" }));
    await waitFor(() => expect(lastToast()?.text).toBe("boom"));
    expect(lastToast()?.error).toBe(true);
    expect(screen.getByTestId("thread-card")).toBeInTheDocument();
  });
});

describe("DraftCard", () => {
  const noop = () => {};
  it("posts a line comment with line and side, then cancels itself", async () => {
    const api = makeApi();
    const cancel = vi.fn();
    render(<DraftCard draft={{ filePath: "a.txt", line: 4, side: "old" }} actor="yuri" api={api} cancel={cancel} />);
    expect(screen.getByText("old · line 4")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Comment on this line…")).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox"), "  why?  ");
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect(api.create).toHaveBeenCalledWith({ filePath: "a.txt", body: "why?", line: 4, side: "old" });
    await waitFor(() => expect(cancel).toHaveBeenCalled());
  });

  it("a file-level draft sends neither line nor side; a doc block sends endLine only past line", async () => {
    const api = makeApi();
    const { rerender } = render(<DraftCard draft={{ filePath: "a.txt", line: 0, side: "new" }} actor="y" api={api} cancel={noop} />);
    expect(screen.getByPlaceholderText("Comment on this file…")).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox"), "whole file");
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect(api.create).toHaveBeenLastCalledWith({ filePath: "a.txt", body: "whole file" });
    rerender(<DraftCard draft={{ filePath: "R.md", line: 3, endLine: 6, side: "new" }} actor="y" api={api} cancel={noop} />);
    expect(screen.getByText("new · lines 3–6")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Comment on this block…")).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox"), "block");
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect(api.create).toHaveBeenLastCalledWith({ filePath: "R.md", body: "block", line: 3, side: "new", endLine: 6 });
    rerender(<DraftCard draft={{ filePath: "R.md", line: 3, endLine: 3, side: "new" }} actor="y" api={api} cancel={noop} />);
    await userEvent.type(screen.getByRole("textbox"), "one line");
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect(api.create).toHaveBeenLastCalledWith({ filePath: "R.md", body: "one line", line: 3, side: "new" });
  });

  it("an evidence draft posts {evidenceId, body}; persistent has no cancel; Cmd+Enter submits; empty is ignored", async () => {
    const api = makeApi();
    render(<DraftCard draft={{ filePath: "evidence:ev-aaaaaa", line: 0, side: "new", evidenceId: "ev-aaaaaa" }} actor="y" api={api} cancel={noop} persistent inputId="box" />);
    expect(screen.queryByRole("button", { name: "cancel" })).toBeNull();
    expect(screen.getByText("⌘↵ to submit")).toBeInTheDocument();
    const box = screen.getByRole("textbox");
    expect(box).toHaveAttribute("id", "box");
    fireEvent.keyDown(box, { key: "Enter", metaKey: true });
    expect(api.create).not.toHaveBeenCalled();
    await userEvent.type(box, "nice");
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(api.create).toHaveBeenCalledWith({ evidenceId: "ev-aaaaaa", body: "nice" }));
  });

  it("a failed create keeps the draft and toasts", async () => {
    const api = makeApi({ create: vi.fn(async () => { throw new Error("nope"); }) });
    const cancel = vi.fn();
    render(<DraftCard draft={{ filePath: "a.txt", line: 1, side: "new" }} actor="y" api={api} cancel={cancel} />);
    await userEvent.type(screen.getByRole("textbox"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(lastToast()?.text).toBe("nope"));
    expect(cancel).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toHaveValue("x");
  });
});

describe("ReviewHeader and the send batch", () => {
  it("shows the counts label and the open count on the button; All resolved replaces the label", () => {
    const list = threadList([thread({ status: "open" }), thread({ id: "t2", status: "resolved" })]);
    const { rerender } = render(<ReviewHeader list={list as never} sending={false} onSend={() => {}} />);
    expect(screen.getByTestId("review-header")).toHaveTextContent("COMMENTS · 1 open · 1 ✓");
    expect(screen.getByRole("button", { name: "send to agent (1)" })).toBeEnabled();
    rerender(<ReviewHeader list={threadList([thread({ status: "resolved" })]) as never} sending={false} onSend={() => {}} />);
    expect(screen.getByTestId("review-header")).toHaveTextContent("All resolved");
    expect(screen.getByRole("button", { name: "send to agent (0)" })).toBeDisabled();
    rerender(<ReviewHeader list={undefined} sending={false} onSend={() => {}} />);
    expect(screen.queryByTestId("review-header")).toBeNull();
  });

  it("useSendToAgent is single-flight, lists the sent cards, and says when nothing was open", async () => {
    let release: (value: unknown) => void = () => {};
    const send = vi.fn(() => new Promise((resolve) => { release = resolve; }));
    const { result } = renderHook(() => useSendToAgent(makeApi({ send: send as never })));
    let first: Promise<void>;
    act(() => { first = result.current.send(); void result.current.send(); });
    expect(send).toHaveBeenCalledTimes(1);
    expect(result.current.sending).toBe(true);
    await act(async () => { release({ sent: [{ id: "c1", location: "a.txt:2", author: "yuri", body: "[review new:2] hi" }], counts: {} }); await first; });
    expect(result.current.sending).toBe(false);
    expect(result.current.sent).toHaveLength(1);
    render(<SentPanel sent={result.current.sent} onClear={result.current.clear} />);
    expect(screen.getByTestId("sent-panel")).toHaveTextContent("a.txt:2 · yuri · hi");
    act(() => result.current.clear());
    expect(result.current.sent).toHaveLength(0);

    send.mockImplementation(async () => ({ sent: [], counts: {} }));
    await act(async () => { await result.current.send(); });
    expect(lastToast()?.text).toBe("nothing open to send");
    send.mockImplementation(async () => { throw new Error("down"); });
    await act(async () => { await result.current.send(); });
    expect(lastToast()?.text).toBe("send failed: down");
  });
});
