/**
 * The diff modal: one file of the task's diff over the current screen (opened from the task view's
 * CHANGES rows, a MINIMAP bar, `◧ open diff`). Export for the task view:
 *
 *   {open && <DiffModal project={key} issueId={id} path={path} hunk={hunk} onClose={() => setOpen(false)} />}
 *
 * `path` defaults the host's choice (first file needing review, else first); `hunk` is the 0-based
 * MINIMAP hunk to scroll to (retried until the diff has rendered). Backdrop click or Esc closes;
 * `⤢ full view` goes to `/p/<key>/tasks/<id>/diff?file=<path>` unless the host passes `onExpand`.
 */
import { useRouter } from "@tanstack/react-router";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { diffPath } from "@/lib/project";
import { DiffReview } from "./diff-review";

export interface DiffModalProps {
  readonly project: string;
  readonly issueId: string;
  readonly path?: string | undefined;
  readonly hunk?: number | null | undefined;
  readonly onClose: () => void;
  readonly onExpand?: ((path: string) => void) | undefined;
}

export const DiffModal = ({ project, issueId, path, hunk, onClose, onExpand }: DiffModalProps) => {
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | undefined;
  const expand = (file: string): void => {
    onClose();
    if (onExpand !== undefined) { onExpand(file); return; }
    const target = diffPath(project, issueId, file);
    if (router !== undefined) router.history.push(target); else location.assign(target);
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        className="h-[88vh]"
        aria-describedby={undefined}
        data-testid="diff-modal"
        // Esc is the modal's own (a focused field takes the first one), not Radix's.
        onEscapeKeyDown={(e) => e.preventDefault()}
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <DialogTitle className="sr-only">diff of {issueId}</DialogTitle>
        <DialogDescription className="sr-only">one changed file with its review comments</DialogDescription>
        <DiffReview project={project} issueId={issueId} mode="modal" initialFile={path} initialHunk={hunk} onClose={onClose} onExpand={expand} />
      </DialogContent>
    </Dialog>
  );
};
