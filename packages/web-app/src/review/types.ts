/** Wire shapes of the review verbs, read straight off the verb table (W9): nothing is hand-declared. */
import type { RpcResult } from "@/lib/rpc";

export type ReviewPayload = RpcResult<"review.get">;
export type ReviewThreadList = RpcResult<"review.thread.list">;
export type ReviewThread = ReviewThreadList["threads"][number];
export type ReviewComment = ReviewThread["comments"][number];
export type ReviewSendResult = RpcResult<"review.send">;
export type ReviewCard = ReviewSendResult["sent"][number];
export type ReviewEvidence = ReviewPayload["evidence"][number];
export type ReviewStatus = ReviewThread["status"];
export type ReviewSide = "old" | "new";
export type ReviewFileRead = RpcResult<"review.file.read">;
export type DocBlock = NonNullable<ReviewFileRead["blocks"]>[number];

/** Where a draft will land: a line (or range) of a file, the whole file (`line` 0) or an evidence item. */
export interface Draft {
  readonly filePath: string;
  readonly line: number;
  readonly side: ReviewSide;
  /** Evidence comment target: posted as `{ evidenceId }`, stored at `evidence:<id>`. */
  readonly evidenceId?: string;
  /** Doc block range end: posted as `endLine` when past `line`. */
  readonly endLine?: number;
}
