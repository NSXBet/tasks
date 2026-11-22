/**
 * Mount points between the task view and the review screens (`src/review/*`):
 *
 *  - {@link DiffTabMount}   the Diff tab's panel body: the real embedded diff review, mounted once per task;
 *  - {@link diffHref}       the full diff page address `/p/<key>/tasks/<id>/diff[?file=]`;
 *  - {@link fileHref}       the file artifact view `/p/<key>/tasks/<id>/file?path=`;
 *  - {@link evidenceHref}   the evidence artifact view `/p/<key>/tasks/<id>/file?evidence=`;
 *  - `useArtifactViews`     openers for the diff modal and the image viewer (rendered by `ArtifactOverlays`).
 */
import { Component, type ErrorInfo, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { create } from "zustand";
import { currentBundle, withReview } from "@/lib/project";
import { DiffReview } from "@/review/diff-review";
import { useDiffModalOpen, useOverlays } from "@/review/overlays";

const base = (project: string, id: string): string => `/p/${encodeURIComponent(project)}/tasks/${encodeURIComponent(id)}`;

export const diffHref = (project: string, id: string, file?: string): string => withReview(`${base(project, id)}/diff${file === undefined ? "" : `?file=${encodeURIComponent(file)}`}`);
export const fileHref = (project: string, id: string, path: string): string => withReview(`${base(project, id)}/file?path=${encodeURIComponent(path)}`);
export const evidenceHref = (project: string, id: string, evidence: string): string => withReview(`${base(project, id)}/file?evidence=${encodeURIComponent(evidence)}`);

export interface ArtifactViews {
  /** Open the diff modal on `file` (at `hunk` when given; null: the first file needing review). */
  readonly openDiff: (project: string, id: string, file: string | null, hunk: number | null) => void;
  /** Open the image viewer on one evidence image (zoom, pan). */
  readonly openViewer: (project: string, id: string, evidence: string) => void;
}

export const useArtifactViews = create<ArtifactViews>(() => ({
  openDiff: (project, id, file, hunk) => useOverlays.getState().openDiff(project, id, file, hunk),
  openViewer: (project, id, evidence) => useOverlays.getState().openViewer(project, id, evidence),
}));

export interface DiffTabProps { readonly project: string; readonly id: string; readonly reviewable: boolean }

/** A render error inside the diff must not take the task view down (inventory 2.4 item 15). */
class DiffBoundary extends Component<{ readonly children: ReactNode }, { readonly failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  override componentDidCatch(error: Error, info: ErrorInfo): void { console.error("diff view failed", error, info.componentStack); }
  override render(): ReactNode {
    return this.state.failed ? <div id="noDiff" role="alert" className="p-6 text-sm text-muted-foreground">the diff view failed to load — reload the page</div> : this.props.children;
  }
}

/**
 * The Diff tab's panel: the embedded diff review, mounted once per task (the caller keys it by task and
 * drops it on a tab switch) and kept across data refreshes. While the modal is open the tab holds no
 * diff: one diff instance at a time.
 */
export const DiffTabMount = ({ project, id, reviewable }: DiffTabProps) => {
  const navigate = useNavigate();
  const modalOpen = useDiffModalOpen();
  if (!reviewable) {
    return (
      <div data-mount="task-diff-tab" data-project={project} data-task={id} className="p-6 text-sm text-muted-foreground">
        <span id="noDiff">
          no changes to review yet on {id}. It needs a branch and a changeset base (<code>tk work {id}</code>)
        </span>
      </div>
    );
  }
  return (
    <div data-mount="task-diff-tab" data-project={project} data-task={id} className="rounded-md border border-border">
      {modalOpen ? null : (
        <DiffBoundary>
          <DiffReview
            project={project}
            issueId={id}
            embedded
            onOpenFile={(path) => void navigate({ to: "/p/$key/tasks/$id/file", params: { key: project, id }, search: { path, review: currentBundle() } })}
          />
        </DiffBoundary>
      )}
    </div>
  );
};
