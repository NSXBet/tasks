/**
 * Typed RPC client for `POST /api/rpc` (W9). One function, `rpc(method, params,
 * {project})`; the wire types come straight from `@tasks/rpc` (type-only
 * imports: the browser never loads server code) and the protocol version from
 * its dependency-free `protocol.ts`.
 *
 * Project addressing (W10): `{ project }` is sent as the `x-tk-project`
 * request header. Without it the server answers for its active workspace,
 * which is what the legacy page relies on.
 *
 * `RpcContract` lists the verbs the app calls with their params and result.
 * `VERB_TABLE` in `@tasks/rpc` is a `Record<string, RpcVerb>` (handlers return
 * `unknown`), so per-verb types cannot be inferred from it yet; the contract
 * is hand-written beside the call sites and `test/rpc.test.ts` pins every
 * method in it to a real verb.
 */
import type { RpcRequest, RpcResponse, RpcWireError } from "@tasks/rpc";
import type { TasksSurface } from "@tasks/surface";
import { PROTOCOL_VERSION } from "@tasks/rpc-protocol";

/** The request header that names the project a call is for. Mirrors `PROJECT_HEADER` in `packages/web/src/server.ts`. */
export const PROJECT_HEADER = "x-tk-project";

/** `issue.show`: the surface returns a Result; the wire carries its `value` (failures come back as RpcError). */
type ShowResult = Extract<Awaited<ReturnType<TasksSurface["show"]>>, { ok: true }>["value"];

/** Verbs the app calls: `params` in, `result` out. Add a line when a screen needs a verb. */
export interface RpcContract {
  "issue.show": { params: { id: string }; result: ShowResult };
  "board.get": { params: Record<string, never>; result: { issues: readonly ShowResult[] } & Record<string, unknown> };
}
export type RpcMethod = keyof RpcContract;
/** Every method named in {@link RpcContract}, for conformance tests against the server's verb list. */
export const CONTRACT_METHODS: readonly RpcMethod[] = ["issue.show", "board.get"];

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
  params: RpcContract[M]["params"],
  options: RpcOptions = {},
): Promise<RpcContract[M]["result"]> => {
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
  if (body.ok === true) return body.value as RpcContract[M]["result"];
  throw new RpcError(body.error?.kind ?? "transport", body.error?.message ?? `HTTP ${response.status}`, response.status);
};
