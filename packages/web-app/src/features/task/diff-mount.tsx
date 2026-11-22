/**
 * MOUNT POINTS for tasks-5ogj (the diff screens, being built in parallel).
 * The task view needs five things from them and builds none:
 *
 *  - {@link DiffTabMount}   the Diff tab's panel body (the diff mounted once per task, `embedded`);
 *  - {@link diffHref}       the full diff page address `/p/<key>/tasks/<id>/diff[?file=]`;
 *  - {@link fileHref}       the file artifact view `/p/<key>/tasks/<id>/file?path=`;
 *  - {@link evidenceHref}   the evidence artifact view `/p/<key>/tasks/<id>/file?evidence=`;
 *  - `useArtifactViews`     openers for the diff modal and the image viewer.
 *
 * Until 5ogj lands, the openers fall back to plain navigation (a full-page
 * link, or the image blob in a new tab), so nothing here is a dead end.
 * 5ogj replaces {@link DiffTabMount}'s body and calls `useArtifactViews.setState`
 * with its modal/viewer openers; the task view code does not change.
 */
import { create } from "zustand";
import { blobUrl } from "./format";

const base = (project: string, id: string): string => `/p/${encodeURIComponent(project)}/tasks/${encodeURIComponent(id)}`;

export const diffHref = (project: string, id: string, file?: string): string => `${base(project, id)}/diff${file === undefined ? "" : `?file=${encodeURIComponent(file)}`}`;
export const fileHref = (project: string, id: string, path: string): string => `${base(project, id)}/file?path=${encodeURIComponent(path)}`;
export const evidenceHref = (project: string, id: string, evidence: string): string => `${base(project, id)}/file?evidence=${encodeURIComponent(evidence)}`;

export interface ArtifactViews {
  /** Open the diff modal on `file` (at `hunk` when given). */
  readonly openDiff: (project: string, id: string, file: string | null, hunk: number | null) => void;
  /** Open the image viewer on one evidence image (zoom, pan). */
  readonly openViewer: (project: string, id: string, evidence: string) => void;
}

export const useArtifactViews = create<ArtifactViews>(() => ({
  openDiff: (project, id, file) => { location.assign(diffHref(project, id, file ?? undefined)); },
  openViewer: (project, id, evidence) => { window.open(blobUrl(project, id, evidence), "_blank", "noopener"); },
}));

export interface DiffTabProps { readonly project: string; readonly id: string; readonly reviewable: boolean }

/** The Diff tab's panel. Placeholder: tasks-5ogj mounts the embedded diff here. */
export const DiffTabMount = ({ project, id, reviewable }: DiffTabProps) => (
  <div data-mount="task-diff-tab" data-project={project} data-task={id} className="rounded-md border border-dashed border-border p-6 text-sm text-muted-foreground">
    {reviewable ? (
      <>
        The embedded diff mounts here (tasks-5ogj). <a className="underline" href={diffHref(project, id)}>Open the full diff page</a>.
      </>
    ) : (
      <span id="noDiff">
        no changes to review yet on {id}. It needs a branch and a changeset base (<code>tk work {id}</code>)
      </span>
    )}
  </div>
);
