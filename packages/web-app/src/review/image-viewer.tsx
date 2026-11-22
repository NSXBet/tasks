/**
 * Image viewer overlay: zoom, pan, step through the task's images, comment on the image, delete it.
 * Opens over any screen (the task view's Evidence tab, the evidence view); `onClose` is the host's.
 *
 * Keys (not while typing): arrows step with wrap, `+`/`=`/`-` zoom x1.25 (0.25 to 8); Esc closes
 * (also from the comment box). Wheel zooms around the cursor, drag pans, double-click or `fit`
 * resets. The comment box writes a review thread on the image (`review.thread.create` with
 * `evidenceId`), the same as the Evidence tab's box. `delete` detaches the blob (`issue.detachBlob`)
 * after a native confirm; comments keep the `evidence:<id>` reference.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Dialog, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { rpc } from "@/lib/rpc";
import { useRpcQuery } from "@/lib/queries";
import { blobUrl } from "@/features/task/format";
import { invalidateReview } from "./data";
import { fmtSize, inEditable, messageOf } from "./format";
import { toast } from "@/store/toast";

export interface ViewerImage {
  readonly id: string;
  readonly name: string;
  readonly mime: string;
  /** Bytes; looked up on the task when the host does not know it. */
  readonly size?: number;
}

const MIN = 0.25;
const MAX = 8;
const clamp = (zoom: number): number => Math.min(MAX, Math.max(MIN, zoom));

const vbtn = "rounded-lg border border-white/25 bg-white/10 px-3 py-1 text-[13px] text-white/90 hover:border-white/45 hover:bg-white/15 disabled:opacity-50";

export const ImageViewer = ({ project, issueId, images, startId, onClose }: {
  readonly project: string;
  readonly issueId: string;
  readonly images: readonly ViewerImage[];
  readonly startId: string;
  readonly onClose: () => void;
}) => {
  const client = useQueryClient();
  const [items, setItems] = useState<readonly ViewerImage[]>(images);
  const [index, setIndex] = useState(Math.max(0, images.findIndex((image) => image.id === startId)));
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  // State, not a ref: the dialog's content mounts a pass after this component, and the wheel listener needs the node.
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const issue = useRpcQuery("issue.show", { id: issueId }, { project });
  const current = items[index];
  const multi = items.length > 1;
  const sizeOf = (image: ViewerImage): number | undefined =>
    image.size ?? (issue.data?.attachments as readonly { id?: string; size?: number }[] | undefined)?.find((a) => a.id === image.id)?.size;

  const reset = useCallback(() => setView({ zoom: 1, x: 0, y: 0 }), []);
  const count = items.length;
  const step = useCallback((dir: number) => {
    if (count < 2) return;
    setIndex((i) => (i + dir + count) % count);
    reset();
  }, [count, reset]);
  const zoomBy = useCallback((factor: number) => setView((v) => ({ ...v, zoom: clamp(v.zoom * factor) })), []);

  // Nothing left (or the list was empty): close.
  useEffect(() => { if (current === undefined) onClose(); }, [current, onClose]);

  // Keys (Esc is Radix's, so it also works from the comment box).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (inEditable(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft") { e.preventDefault(); step(-1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); step(1); }
      else if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomBy(1.25); }
      else if (e.key === "-") { e.preventDefault(); zoomBy(1 / 1.25); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [step, zoomBy]);

  // Wheel zoom keeps the cursor point stationary; non-passive so the page does not scroll.
  useEffect(() => {
    const el = stage;
    if (el === null) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const dx = e.clientX - rect.left - rect.width / 2;
      const dy = e.clientY - rect.top - rect.height / 2;
      setView((v) => {
        const next = clamp(v.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
        const k = next / v.zoom;
        return { zoom: next, x: dx - (dx - v.x) * k, y: dy - (dy - v.y) * k };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [stage]);

  const postComment = async (): Promise<void> => {
    const body = comment.trim();
    if (current === undefined || !body || busy) return;
    setBusy(true);
    try {
      await rpc("review.thread.create", { id: issueId, evidenceId: current.id, body }, { project });
      setComment("");
      toast(`commented at evidence:${current.id}`);
      await invalidateReview(client, project);
    } catch (cause) {
      toast(messageOf(cause, "comment failed"), true);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (current === undefined) return;
    if (!confirm(`Delete ${current.name}? Existing comments keep the evidence reference.`)) return;
    try {
      await rpc("issue.detachBlob", { id: issueId, ref: current.id }, { project });
    } catch (cause) {
      toast(messageOf(cause, "delete failed"), true);
      return;
    }
    toast(`deleted ${current.name} (comments preserved)`);
    setItems((all) => all.filter((image) => image.id !== current.id));
    setIndex((i) => Math.max(0, Math.min(i, items.length - 2)));
    reset();
    void client.invalidateQueries({ queryKey: ["rpc", project] });
  };

  if (current === undefined) return null;
  const size = sizeOf(current);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[100] bg-black/80" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          data-testid="image-viewer"
          className="fixed inset-0 z-[101] flex flex-col text-white focus:outline-none"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <DialogTitle className="sr-only">image viewer</DialogTitle>
          <DialogDescription className="sr-only">zoom, pan, comment on or delete the image</DialogDescription>
          <div className="flex items-center gap-2.5 px-3.5 py-2.5 text-[13px] text-white/90">
            <span className="max-w-[34vw] truncate font-semibold" data-testid="viewer-name">{current.name}</span>
            <span className="whitespace-nowrap text-[11px] text-white/55" data-testid="viewer-meta">
              {current.mime} · {size !== undefined ? `${fmtSize(size)} · ` : ""}{index + 1}/{items.length}
            </span>
            <span className="flex-1" />
            <button className={vbtn} style={{ visibility: multi ? "visible" : "hidden" }} title="previous image (←)" aria-label="previous image" onClick={() => step(-1)}>‹</button>
            <span className="min-w-[46px] text-center text-xs text-white/70" data-testid="viewer-zoom">{Math.round(view.zoom * 100)}%</span>
            <button className={vbtn} style={{ visibility: multi ? "visible" : "hidden" }} title="next image (→)" aria-label="next image" onClick={() => step(1)}>›</button>
            <button className={vbtn} title="reset zoom and pan" onClick={reset}>fit</button>
            <button className={`${vbtn} border-red-400/45 text-red-300 hover:bg-red-500/20`} title="remove attachment — comments keep the evidence reference" onClick={() => void remove()}>delete</button>
            <button className={vbtn} title="esc" aria-label="close" onClick={onClose}>✕</button>
          </div>
          <div
            ref={setStage}
            className={`flex flex-1 touch-none items-center justify-center overflow-hidden ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
            onPointerDown={(e) => {
              drag.current = { x: e.clientX, y: e.clientY, px: view.x, py: view.y };
              e.currentTarget.setPointerCapture(e.pointerId);
              setDragging(true);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (d !== null) setView((v) => ({ ...v, x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y }));
            }}
            onPointerUp={() => { drag.current = null; setDragging(false); }}
            onDoubleClick={reset}
          >
            <img
              src={blobUrl(project, issueId, current.id)}
              alt={current.name}
              draggable={false}
              className="max-h-full max-w-[94vw] select-none rounded-md shadow-2xl"
              style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`, transformOrigin: "center center" }}
            />
          </div>
          <div className="flex gap-2 border-t border-white/10 px-3.5 py-2.5">
            <input
              className="flex-1 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-[13px] text-white/90 outline-none placeholder:text-white/45 focus:border-white/45"
              placeholder="Comment on this image — a review thread on evidence:ev-… so the reference survives deletion"
              aria-label="comment on this image"
              value={comment}
              disabled={busy}
              onChange={(e) => setComment(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void postComment(); } }}
            />
            <button className={vbtn} disabled={busy} onClick={() => void postComment()}>Comment</button>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </Dialog>
  );
};
