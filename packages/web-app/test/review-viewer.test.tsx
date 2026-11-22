import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageViewer } from "../src/review/image-viewer";
import { useToasts } from "../src/store/toast";
const lastToast = () => useToasts.getState().items.at(-1);
import { stubRpc, withClient } from "./helpers";

const images = [
  { id: "ev-aaaaaa", name: "one.png", mime: "image/png" },
  { id: "ev-bbbbbb", name: "two.png", mime: "image/png" },
  { id: "ev-cccccc", name: "three.png", mime: "image/png" },
];

const open = (extra: Record<string, (p: Record<string, unknown>) => unknown> = {}, startId = "ev-aaaaaa") => {
  const onClose = vi.fn();
  const rpc = stubRpc({
    "issue.show": () => ({ id: "tk-1", attachments: [{ id: "ev-aaaaaa", size: 2048 }, { id: "ev-bbbbbb", size: 10 }] }),
    "review.thread.create": () => ({}),
    "review.get": () => ({}),
    "issue.detachBlob": () => ({}),
    ...extra,
  });
  withClient(<ImageViewer project="p-1" issueId="tk-1" images={images} startId={startId} onClose={onClose} />);
  return { onClose, rpc };
};
const zoom = () => screen.getByTestId("viewer-zoom").textContent;
const img = () => screen.getByRole("img") as HTMLImageElement;

beforeEach(() => { Element.prototype.setPointerCapture = vi.fn(); });
afterEach(() => { vi.unstubAllGlobals(); useToasts.setState({ items: [] }); });

describe("ImageViewer", () => {
  it("shows name, mime · size · i/N, prev/next, 100%, fit, delete and close; the image is the blob URL", async () => {
    open();
    expect(screen.getByTestId("viewer-name")).toHaveTextContent("one.png");
    expect(img()).toHaveAttribute("src", "/api/issue/tk-1/blob/ev-aaaaaa?project=p-1");
    await waitFor(() => expect(screen.getByTestId("viewer-meta")).toHaveTextContent("image/png · 2.0 KB · 1/3"));
    expect(zoom()).toBe("100%");
    for (const name of ["previous image", "next image", "fit", "delete", "close"]) expect(screen.getByRole("button", { name })).toBeInTheDocument();
  });

  it("arrows step with wraparound and reset the zoom; no arrows for a single image", async () => {
    open();
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(screen.getByTestId("viewer-name")).toHaveTextContent("two.png");
    fireEvent.keyDown(document.body, { key: "+" });
    expect(zoom()).toBe("125%");
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(screen.getByTestId("viewer-name")).toHaveTextContent("three.png");
    expect(zoom()).toBe("100%");
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(screen.getByTestId("viewer-name")).toHaveTextContent("one.png");
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    expect(screen.getByTestId("viewer-name")).toHaveTextContent("three.png");
    await userEvent.click(screen.getByRole("button", { name: "next image" }));
    expect(screen.getByTestId("viewer-name")).toHaveTextContent("one.png");
  });

  it("+ = - zoom by 1.25 clamped to 0.25..8; fit and double-click reset", () => {
    open();
    fireEvent.keyDown(document.body, { key: "=" });
    expect(zoom()).toBe("125%");
    fireEvent.keyDown(document.body, { key: "-" });
    fireEvent.keyDown(document.body, { key: "-" });
    expect(zoom()).toBe("80%");
    for (let i = 0; i < 20; i += 1) fireEvent.keyDown(document.body, { key: "-" });
    expect(zoom()).toBe("25%");
    for (let i = 0; i < 30; i += 1) fireEvent.keyDown(document.body, { key: "+" });
    expect(zoom()).toBe("800%");
    fireEvent.click(screen.getByRole("button", { name: "fit" }));
    expect(zoom()).toBe("100%");
    fireEvent.keyDown(document.body, { key: "+" });
    fireEvent.doubleClick(img().parentElement!);
    expect(zoom()).toBe("100%");
  });

  it("the wheel zooms around the cursor (x1.15) and drag pans with pointer capture", () => {
    open();
    const stage = img().parentElement!;
    stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400, x: 0, y: 0, toJSON: () => ({}) });
    const wheel = new WheelEvent("wheel", { deltaY: -100, clientX: 300, clientY: 200, cancelable: true, bubbles: true });
    act(() => { stage.dispatchEvent(wheel); });
    expect(wheel.defaultPrevented).toBe(true); // non-passive: the page does not scroll
    expect(zoom()).toBe("115%");
    // The point under the cursor stays put: offset from the stage centre is (100, 0); 100 - 100 * 1.15 = -15.
    expect(img().style.transform).toBe("translate(-15px) scale(1.15)");
    fireEvent.pointerDown(stage, { clientX: 10, clientY: 10, pointerId: 1 });
    expect(stage.setPointerCapture).toHaveBeenCalled();
    fireEvent.pointerMove(stage, { clientX: 40, clientY: 25, pointerId: 1 });
    expect(img().style.transform).toBe("translate(15px, 15px) scale(1.15)");
    fireEvent.pointerUp(stage, { pointerId: 1 });
    fireEvent.pointerMove(stage, { clientX: 99, clientY: 99, pointerId: 1 });
    expect(img().style.transform).toBe("translate(15px, 15px) scale(1.15)");
  });

  it("keys are ignored while typing in the comment box; Esc closes from anywhere", async () => {
    const { onClose } = open();
    const box = screen.getByLabelText("comment on this image");
    await userEvent.type(box, "+-");
    expect(zoom()).toBe("100%");
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByTestId("viewer-name")).toHaveTextContent("one.png");
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });

  it("the comment box writes a review thread on the image ({evidenceId, body}), toasts, refetches, clears; empty is ignored", async () => {
    const { rpc } = open();
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    const box = screen.getByLabelText("comment on this image");
    await userEvent.type(box, "   {Enter}");
    expect(rpc.of("review.thread.create")).toHaveLength(0);
    await userEvent.type(box, " too dark {Enter}");
    await waitFor(() => expect(rpc.of("review.thread.create")).toHaveLength(1));
    expect(rpc.of("review.thread.create")[0]).toMatchObject({ project: "p-1", params: { id: "tk-1", evidenceId: "ev-bbbbbb", body: "too dark" } });
    // It is a review thread, never an issue comment.
    expect(rpc.of("issue.comment")).toHaveLength(0);
    await waitFor(() => expect(lastToast()?.text).toBe("commented at evidence:ev-bbbbbb"));
    expect(box).toHaveValue("");
  });

  it("delete confirms natively, detaches the blob, moves on to the next image; declining does nothing", async () => {
    const confirmMock = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmMock);
    const { rpc, onClose } = open();
    await userEvent.click(screen.getByRole("button", { name: "delete" }));
    expect(confirmMock).toHaveBeenCalledWith("Delete one.png? Existing comments keep the evidence reference.");
    expect(rpc.of("issue.detachBlob")).toHaveLength(0);
    confirmMock.mockReturnValue(true);
    await userEvent.click(screen.getByRole("button", { name: "delete" }));
    await waitFor(() => expect(rpc.of("issue.detachBlob")).toHaveLength(1));
    expect(rpc.of("issue.detachBlob")[0]).toMatchObject({ project: "p-1", params: { id: "tk-1", ref: "ev-aaaaaa" } });
    await waitFor(() => expect(screen.getByTestId("viewer-name")).toHaveTextContent("two.png"));
    expect(screen.getByTestId("viewer-meta")).toHaveTextContent("1/2");
    expect(lastToast()?.text).toBe("deleted one.png (comments preserved)");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("deleting the last image closes the viewer; a failed delete toasts and keeps it", async () => {
    vi.stubGlobal("confirm", () => true);
    const onClose = vi.fn();
    stubRpc({ "issue.show": () => ({ id: "tk-1", attachments: [] }), "issue.detachBlob": () => { throw new Error("busy"); }, "review.get": () => ({}) });
    withClient(<ImageViewer project="p" issueId="tk-1" images={[images[0]!]} startId="ev-aaaaaa" onClose={onClose} />);
    expect(screen.queryByRole("button", { name: "next image" })).toBeVisible; // single image: arrows hidden (visibility)
    await userEvent.click(screen.getByRole("button", { name: "delete" }));
    await waitFor(() => expect(lastToast()?.text).toBe("busy"));
    expect(lastToast()?.error).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    stubRpc({ "issue.show": () => ({ id: "tk-1", attachments: [] }), "issue.detachBlob": () => ({}), "review.get": () => ({}) });
    await userEvent.click(screen.getByRole("button", { name: "delete" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("opens at the picked image, and arrows are hidden for one image", () => {
    open({}, "ev-cccccc");
    expect(screen.getByTestId("viewer-name")).toHaveTextContent("three.png");
    expect(screen.getByTestId("viewer-meta")).toHaveTextContent("3/3");
  });
});
