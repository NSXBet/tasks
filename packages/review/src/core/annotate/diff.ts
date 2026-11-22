/**
 * Anchors for notes on a diff (plannotator-tui `annotation.rs` `anchor_text` /
 * `anchor_context`, mapped onto the quote anchor): the quote is the selected
 * lines as the patch shows them, `prefix` / `suffix` up to two lines of the
 * same side on either hand. The placement (file, side, line range) rides on the
 * review thread itself, as for the web diff; a whole-file or whole-change note
 * has no quote and says so with its `scope`.
 */
import type { AnnotationAnchor, AnnotationKind, AnnotationScope } from "./anchor";

/** The thread placement of a note on the whole change (no file). */
export const CHANGE_PATH = "tk:change";

/** Context lines kept on each side of a quoted diff range. */
export const DIFF_CONTEXT_LINES = 2;

export const diffAnchor = (input: {
  readonly kind: AnnotationKind;
  readonly quote?: string;
  readonly before?: readonly string[];
  readonly after?: readonly string[];
  readonly scope?: AnnotationScope;
}): AnnotationAnchor => ({
  kind: input.kind,
  ...(input.scope === undefined ? {} : { scope: input.scope }),
  quote: input.quote ?? "",
  prefix: (input.before ?? []).slice(-DIFF_CONTEXT_LINES).join("\n"),
  suffix: (input.after ?? []).slice(0, DIFF_CONTEXT_LINES).join("\n"),
});
