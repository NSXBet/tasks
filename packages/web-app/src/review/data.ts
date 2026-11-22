/**
 * Review data over the verb route (W9): reads are TanStack queries keyed by project, so a live
 * `/ws` frame (see `lib/live.ts`) refetches them; writes call the verb and invalidate the review
 * reads of that project. Nothing here knows REST.
 */
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { rpc, type RpcMethod, type RpcParams, type RpcResult } from "@/lib/rpc";
import { rpcKey, useRpcQuery } from "@/lib/queries";
import type { ReviewPayload, ReviewThreadList, ReviewSendResult } from "./types";

/** The acting user (author chip "you"); from the board payload, which the rest of the app already loads. */
export const useActor = (project: string): string => useRpcQuery("board.get", {}, { project }).data?.actor ?? "";

export const useReviewPayload = (project: string, id: string) =>
  useQuery<ReviewPayload>({
    queryKey: rpcKey(project, "review.get", { id }),
    queryFn: ({ signal }) => rpc("review.get", { id }, { project, signal }),
  });

export const useThreadList = (project: string, id: string) =>
  useQuery<ReviewThreadList>({
    queryKey: rpcKey(project, "review.thread.list", { id }),
    queryFn: ({ signal }) => rpc("review.thread.list", { id }, { project, signal }),
  });

/** Refetch every review read of one task (after a write, and after a send). */
export const invalidateReview = (client: QueryClient, project: string): Promise<unknown> =>
  Promise.all(
    ["review.get", "review.thread.list", "review.taskview", "review.file.read"].map((method) =>
      client.invalidateQueries({ queryKey: ["rpc", project, method] }),
    ),
  );

/** Calls a review verb for `project` and refetches the review reads afterwards. */
export const useReviewWrite = (project: string): (<M extends RpcMethod>(method: M, params: RpcParams<M>) => Promise<RpcResult<M>>) => {
  const client = useQueryClient();
  return useCallback(
    async (method, params) => {
      const result = await rpc(method, params, { project });
      await invalidateReview(client, project);
      return result;
    },
    [client, project],
  );
};

export interface ReviewThreadApi {
  /** The task these verbs act on (comment bodies resolve `evidence:ev-…` references against it). */
  readonly scope?: { readonly project: string; readonly id: string };
  readonly create: (input: { readonly filePath?: string; readonly evidenceId?: string; readonly body: string; readonly line?: number; readonly side?: string; readonly endLine?: number }) => Promise<unknown>;
  readonly reply: (thread: string, body: string) => Promise<unknown>;
  readonly editComment: (thread: string, comment: string, body: string) => Promise<unknown>;
  readonly setStatus: (thread: string, status: "open" | "resolved" | "dismissed") => Promise<unknown>;
  readonly send: () => Promise<ReviewSendResult>;
}

/** The thread verbs of one task, bound to its project. */
export const useThreadApi = (project: string, id: string): ReviewThreadApi => {
  const write = useReviewWrite(project);
  return useMemo(
    () => ({
      scope: { project, id },
      create: (input) => write("review.thread.create", { id, ...input }),
      reply: (thread, body) => write("review.thread.reply", { id, thread, body }),
      editComment: (thread, comment, body) => write("review.thread.editComment", { id, thread, comment, body }),
      setStatus: (thread, status) => write("review.thread.setStatus", { id, thread, status }),
      send: () => write("review.send", { id }),
    }),
    [write, project, id],
  );
};
