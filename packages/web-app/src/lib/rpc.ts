/**
 * Typed RPC client for `POST /api/rpc` (W9). One function, `rpc(method, params,
 * {project})`; per-verb params and results are inferred from the verb table in
 * `@tasks/rpc` (`VerbContract`, derived from `packages/rpc/src/verbs.ts`: no
 * codegen, nothing hand-written here). Only `import type` from
 * `@tasks/rpc/types` (a type-only entry point), so the browser never loads
 * server code; the protocol version comes from its dependency-free
 * `protocol.ts`.
 *
 * Project addressing (W10): `{ project }` is sent as the `x-tk-project`
 * request header. Without it the server answers for its active workspace,
 * which is what the legacy page relies on. A named project (or none) gives
 * the rooted type; `rpcAll` sends `x-tk-project: *` (every registered
 * project, rootless dispatch) and gets the fan-out envelope, typed
 * `VerbResult<M, "rootless">`.
 */
import type { FanoutMethod, RpcRequest, RpcResponse, RpcWireError, VerbContract, VerbMethod, VerbParams, VerbResult } from "@tasks/rpc/types";
import { PROTOCOL_VERSION } from "@tasks/rpc-protocol";

/** The request header that names the project a call is for. Mirrors `PROJECT_HEADER` in `packages/web/src/server.ts`. */
export const PROJECT_HEADER = "x-tk-project";
/** `x-tk-project: *`: every registered project. Mirrors `ALL_PROJECTS` in `packages/web/src/server.ts`. */
export const ALL_PROJECTS = "*";

/** Every verb the server serves; the contract is the verb table's own types. */
export type RpcMethod = VerbMethod;
export type RpcContract = VerbContract;
export type RpcParams<M extends RpcMethod> = VerbParams<M>;
export type RpcResult<M extends RpcMethod> = VerbResult<M>;

export class RpcError extends Error {
  constructor(readonly kind: string, message: string, readonly status: number) {
    super(message);
    this.name = "RpcError";
  }
}

export interface RpcOptions {
  /** Project key (`<folder>-<6hex>`); omit for the server's active workspace. */
  readonly project?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Test seam; defaults to the global `fetch`. */
  readonly fetch?: typeof fetch | undefined;
}

export const rpc = async <M extends RpcMethod>(
  method: M,
  params: RpcParams<M>,
  options: RpcOptions = {},
): Promise<RpcResult<M>> => {
  const request: Pick<RpcRequest, "v" | "method" | "params"> = { v: PROTOCOL_VERSION, method, params };
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.project !== undefined && options.project !== "") headers[PROJECT_HEADER] = options.project;
  const response = await (options.fetch ?? fetch)("/api/rpc", {
    method: "POST",
    headers,
    body: JSON.stringify(request),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
  let body: Partial<RpcResponse> & { error?: RpcWireError };
  try { body = await response.json(); } catch { throw new RpcError("transport", `HTTP ${response.status}: not JSON`, response.status); }
  if (body.ok === true) return body.value as RpcResult<M>;
  throw new RpcError(body.error?.kind ?? "transport", body.error?.message ?? `HTTP ${response.status}`, response.status);
};

/** A fan-out verb's value over every registered project: `{ workspaces: [{ key, path, value }], skipped }`. */
export type RpcAllResult<M extends FanoutMethod> = VerbResult<M, "rootless">;

/** {@link rpc} for every registered project (`x-tk-project: *`): only fan-out verbs, answered with the envelope. */
export const rpcAll = <M extends FanoutMethod>(method: M, params: RpcParams<M>, options: Omit<RpcOptions, "project"> = {}): Promise<RpcAllResult<M>> =>
  rpc(method, params, { ...options, project: ALL_PROJECTS }) as unknown as Promise<RpcAllResult<M>>;

/** One issue as the board serves it (`board.get`), the shape every screen reads. */
export type BoardIssue = RpcResult<"board.get">["issues"][number];
