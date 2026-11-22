/**
 * The overlays the task view opens over itself (inventory 2.3 and 2.7): the diff modal and the image
 * viewer. A tiny store holds what is open; `useArtifactViews` (features/task/diff-mount) fills it, and
 * {@link ArtifactOverlays} (mounted by the task view) renders it. One diff at a time: while the modal
 * is open the Diff tab's embedded diff steps aside ({@link useDiffModalOpen}).
 */
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { create } from "zustand";
import { evidenceItems } from "@/features/task/evidence-tab";
import { isImage } from "@/features/task/format";
import { currentBundle } from "@/lib/project";
import { useRpcQuery } from "@/lib/queries";
import { DiffModal } from "./diff-modal";
import { ImageViewer } from "./image-viewer";

interface Overlay {
  readonly diff: { readonly project: string; readonly id: string; readonly path: string | undefined; readonly hunk: number | null } | null;
  readonly viewer: { readonly project: string; readonly id: string; readonly evidence: string } | null;
  readonly openDiff: (project: string, id: string, path: string | null, hunk: number | null) => void;
  readonly openViewer: (project: string, id: string, evidence: string) => void;
  readonly close: () => void;
}

export const useOverlays = create<Overlay>((set) => ({
  diff: null,
  viewer: null,
  openDiff: (project, id, path, hunk) => set({ diff: { project, id, path: path ?? undefined, hunk }, viewer: null }),
  openViewer: (project, id, evidence) => set({ viewer: { project, id, evidence }, diff: null }),
  close: () => set({ diff: null, viewer: null }),
}));

/** True while the diff modal is open: the Diff tab keeps no second diff instance then. */
export const useDiffModalOpen = (): boolean => useOverlays((state) => state.diff !== null);

const Viewer = ({ project, id, evidence, onClose }: { readonly project: string; readonly id: string; readonly evidence: string; readonly onClose: () => void }) => {
  const board = useRpcQuery("board.get", {}, { project });
  const view = useRpcQuery("review.taskview", { id }, { project });
  const issue = board.data?.issues.find((candidate) => candidate.id === id);
  const images = issue === undefined ? [] : evidenceItems(issue, view.data).filter((item) => isImage(item.mime));
  if (!images.some((image) => image.id === evidence)) return null;
  return <ImageViewer project={project} issueId={id} images={images} startId={evidence} onClose={onClose} />;
};

/** The default file of the modal: the first one needing review (the Rail's CHANGES rows know), else the first. */
const Modal = ({ diff, onClose }: { readonly diff: NonNullable<Overlay["diff"]>; readonly onClose: () => void }) => {
  const navigate = useNavigate();
  const view = useRpcQuery("review.taskview", { id: diff.id }, { project: diff.project });
  const files = (view.data?.changes ?? []).filter((row) => row.kind !== "dir");
  const wanted = diff.path ?? files.find((row) => row.needsReview)?.path ?? files[0]?.path;
  if (diff.path === undefined && view.isPending) return null;
  return (
    <DiffModal
      key={`${diff.project}/${diff.id}/${diff.path ?? ""}/${diff.hunk ?? ""}`}
      project={diff.project}
      issueId={diff.id}
      path={wanted}
      hunk={diff.hunk}
      onClose={onClose}
      onExpand={(file) => { void navigate({ to: "/p/$key/tasks/$id/diff", params: { key: diff.project, id: diff.id }, search: { file, review: currentBundle() } }); }}
    />
  );
};

export const ArtifactOverlays = () => {
  const { diff, viewer, close } = useOverlays();
  // Leaving the page (task switch, route change) closes whatever was open on it.
  useEffect(() => close, [close]);
  return (
    <>
      {diff !== null ? <Modal diff={diff} onClose={close} /> : null}
      {viewer !== null ? <Viewer project={viewer.project} id={viewer.id} evidence={viewer.evidence} onClose={close} /> : null}
    </>
  );
};
