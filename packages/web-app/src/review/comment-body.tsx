/**
 * A comment body with its `evidence:ev-…` references rendered (inventory 2.7 item 6): an image
 * attachment as an inline image (a click opens the viewer), another attachment as a file chip, and an
 * id the task does not have as `<code class="evref">`.
 */
import { evidenceItems } from "@/features/task/evidence-tab";
import { useArtifactViews } from "@/features/task/diff-mount";
import { blobUrl, isImage } from "@/features/task/format";
import { useRpcQuery } from "@/lib/queries";

const REF = /(evidence:ev-[a-z0-9]{6})/;

const Refs = ({ body, project, id }: { readonly body: string; readonly project: string; readonly id: string }) => {
  const board = useRpcQuery("board.get", {}, { project });
  const view = useRpcQuery("review.taskview", { id }, { project });
  const openViewer = useArtifactViews((state) => state.openViewer);
  const issue = board.data?.issues.find((candidate) => candidate.id === id);
  const items = issue === undefined ? (view.data?.evidence ?? []) : evidenceItems(issue, view.data);
  return (
    <>
      {body.split(REF).map((part, index) => {
        if (!REF.test(part)) return part;
        const ref = part.slice("evidence:".length);
        const item = items.find((candidate) => candidate.id === ref);
        if (item === undefined) return <code key={index} className="evref rounded bg-muted px-1 font-mono text-xs">{part}</code>;
        const src = blobUrl(project, id, item.id);
        if (isImage(item.mime)) {
          return (
            <button key={index} type="button" className="my-1 block max-w-full" title={`${part} · ${item.name}`} onClick={() => openViewer(project, id, item.id)}>
              <img className="evimg max-h-48 max-w-full rounded border border-border object-contain" src={src} alt={item.name} />
            </button>
          );
        }
        return <a key={index} className="evchip underline" href={src} target="_blank" rel="noopener" title={part}>📎 {item.name} · {item.mime}</a>;
      })}
    </>
  );
};

export const CommentBody = ({ body, scope }: { readonly body: string; readonly scope?: { readonly project: string; readonly id: string } | undefined }) =>
  scope !== undefined && REF.test(body) ? <Refs body={body} project={scope.project} id={scope.id} /> : <>{body}</>;
