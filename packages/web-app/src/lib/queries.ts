import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { rpc, type RpcContract, type RpcMethod } from "./rpc";

/**
 * Query keys are `["rpc", <project>, <method>, <params>]`. The project is the
 * second element so the live channel can invalidate one project's whole cache
 * with the prefix `["rpc", project]`; calls without a project use `""`.
 */
export const rpcKey = (project: string | undefined, method: string, params?: unknown): readonly unknown[] =>
  params === undefined ? ["rpc", project ?? "", method] : ["rpc", project ?? "", method, params];

/** TanStack Query wrapper over {@link rpc}: typed by the contract, keyed by project + method + params. */
export const useRpcQuery = <M extends RpcMethod>(
  method: M,
  params: RpcContract[M]["params"],
  options: { readonly project?: string | undefined; readonly enabled?: boolean } = {},
): UseQueryResult<RpcContract[M]["result"]> =>
  useQuery({
    queryKey: rpcKey(options.project, method, params),
    queryFn: ({ signal }) => rpc(method, params, { project: options.project, signal }),
    ...(options.enabled !== undefined ? { enabled: options.enabled } : {}),
  });
