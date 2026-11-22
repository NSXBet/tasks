/** The task view wired to the review screens: embedded diff, modal, viewer, evidence references. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOverlays } from "../src/review/overlays";
import { payload, thread, threadList } from "./helpers";
import { KEY, board, fakeRpc, mount, reviewable, taskview } from "./task-helpers";

vi.mock("@pierre/diffs/react", () => import("./pierre-stub"));
vi.mock("@pierre/diffs/edit", () => ({ Editor: class {} }));

afterEach(() => { vi.unstubAllGlobals(); useOverlays.getState().close(); });

const CHANGES = [
  { kind: "file", depth: 0, name: "a.txt", path: "a.txt", status: "M", needsReview: false },
  { kind: "file", depth: 0, name: "b.ts", path: "src/b.ts", status: "A", needsReview: true },
];

const wired = (threads = [thread()] as ReturnType<typeof thread>[]) =>
  fakeRpc({
    "board.get": () => board([reviewable("t-1")]),
    "review.taskview": () => taskview({ changes: CHANGES }),
    "review.get": () => payload(),
    "review.thread.list": () => threadList(threads),
  });

describe("Diff tab", () => {
  it("mounts the real embedded diff review once, naming the project", async () => {
    const rpc = wired();
    await mount(`/p/${KEY}/tasks/t-1?tab=diff`);
    expect(await screen.findByTestId("file-diff")).toHaveAttribute("data-file", "a.txt");
    expect(document.querySelector("[data-mount=task-diff-tab] [data-testid=diff-page]")).not.toBeNull();
    expect(rpc.of("review.get").every((call) => call.project === KEY)).toBe(true);
  });

  it("is dropped on a tab switch", async () => {
    wired();
    const user = userEvent.setup();
    await mount(`/p/${KEY}/tasks/t-1?tab=diff`);
    await screen.findByTestId("file-diff");
    await user.click(screen.getByRole("tab", { name: /EVIDENCE/ }));
    await waitFor(() => expect(screen.queryByTestId("file-diff")).toBeNull());
  });
});

describe("diff modal", () => {
  it("opens from a CHANGES row on that file and closes on Esc", async () => {
    wired();
    const user = userEvent.setup();
    await mount(`/p/${KEY}/tasks/t-1`);
    const panel = within(await waitFor(() => { const el = document.getElementById("rpanel-changes"); expect(el?.textContent).toContain("b.ts"); return el!; }));
    await user.click(panel.getByRole("link", { name: /b\.ts/ }));
    const modal = await screen.findByTestId("diff-modal");
    expect(await within(modal).findByTestId("file-diff")).toHaveAttribute("data-file", "src/b.ts");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("diff-modal")).toBeNull());
  });

  it("a second click on the selected CHANGES tab opens it on the first file needing review; one diff at a time", async () => {
    wired();
    const user = userEvent.setup();
    await mount(`/p/${KEY}/tasks/t-1?tab=diff`);
    await screen.findByTestId("file-diff");
    await user.click(await screen.findByRole("tab", { name: "CHANGES" }));
    const modal = await screen.findByTestId("diff-modal");
    expect(await within(modal).findByTestId("file-diff")).toHaveAttribute("data-file", "src/b.ts");
    expect(screen.getAllByTestId("file-diff")).toHaveLength(1);
  });
});

describe("evidence references in comment bodies", () => {
  it("renders an image reference inline, an unknown id as code", async () => {
    wired([thread({ comments: [{ id: "c-1", body: "[review new:2] see evidence:ev-aaaaaa and evidence:ev-zzzzzz", author: "yuri", createdAt: new Date().toISOString() }] })]);
    await mount(`/p/${KEY}/tasks/t-1?tab=diff`);
    const img = await screen.findByAltText("before.png");
    expect(img).toHaveAttribute("src", `/api/issue/t-1/blob/ev-aaaaaa?project=${KEY}`);
    expect(document.querySelector("code.evref")).toHaveTextContent("evidence:ev-zzzzzz");
  });
});
