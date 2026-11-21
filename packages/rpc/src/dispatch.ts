import { Value } from 'typebox/value';
import type { TasksSurface } from '@tasks/surface';
import { PROTOCOL_VERSION, type RpcRequest, type RpcResponse, type RpcWireError } from './protocol.js';
import { VERB_TABLE, type FanoutEntry, type FanoutResult, type FanoutSkip, type RpcContext, type RpcOutcome, type RpcVerb } from './verbs.js';

/**
 * Transport-agnostic dispatcher: request frame in, outcome out. Transports own
 * the surface lifecycle via {@link SurfaceLease} — the web server memoizes one
 * surface for its lifetime (no-op dispose); the daemon opens/closes per call.
 * Frames are JSON-safe by construction: params are typebox-validated, handlers
 * return wire-safe values.
 */

/** A surface plus how the transport retires it after dispatch settles. */
export interface SurfaceLease {
  readonly surface: TasksSurface;
  /** Called exactly once after the verb settles; resolves when the surface is released. */
  dispose(): Promise<void>;
}

/** Provider that opens a surface per call and closes it after the verb settles. */
export const perCallLease = (open: (root: string) => Promise<TasksSurface>): ((root: string) => Promise<SurfaceLease>) =>
  async (root) => {
    const surface = await open(root);
    return { surface, dispose: () => surface.store.close() };
  };

const fail = (kind: string, message: string): RpcOutcome => ({ ok: false, error: { kind, message } });

/** A registered workspace as the fan-out sees it (a subset of the surface registry entry). */
export interface FanoutTarget {
  readonly key: string;
  readonly path: string;
}

/** Transport capabilities beyond one workspace per call. */
export interface DispatchOptions {
  /** Enumerates registered workspaces. When present, a `fanout` verb called without `root` runs on each one. */
  readonly workspaces?: () => Promise<readonly FanoutTarget[]>;
}

const errorOutcome = (error: unknown, kind: string): RpcOutcome => fail(kind, error instanceof Error ? error.message : String(error));

/** Splits the fan-out-only `workspaces` filter off a verb's params; handlers never see it. */
const splitFilter = (entry: RpcVerb, params: unknown): { readonly params: unknown; readonly filter: readonly string[] | undefined } => {
  if (entry.fanout !== true || typeof params !== 'object' || params === null) return { params, filter: undefined };
  const { workspaces, ...rest } = params as { workspaces?: readonly string[] };
  return { params: rest, filter: workspaces };
};

/**
 * Runs one verb on every (filtered) registered workspace, in parallel. Surfaces are opened
 * through `provide` (the daemon caches them, so this is lazy and shares work with rooted
 * calls). A workspace that cannot be opened, or whose verb fails, lands in `skipped`.
 */
const dispatchFanout = async (
  entry: RpcVerb,
  params: unknown,
  filter: readonly string[] | undefined,
  targets: readonly FanoutTarget[],
  provide: (root: string) => Promise<SurfaceLease>,
  ctx: RpcContext,
): Promise<RpcOutcome> => {
  const selected = filter === undefined ? targets : targets.filter((t) => filter.includes(t.key));
  const settled = await Promise.all(
    selected.map(async (target): Promise<FanoutEntry | FanoutSkip> => {
      let lease: SurfaceLease;
      try {
        lease = await provide(target.path);
      } catch (error) {
        return { key: target.key, path: target.path, error: { kind: 'root_invalid', message: error instanceof Error ? error.message : String(error) } };
      }
      try {
        const outcome = await entry.handler(lease.surface, params, ctx);
        return outcome.ok ? { key: target.key, path: target.path, value: outcome.value } : { key: target.key, path: target.path, error: outcome.error };
      } catch (error) {
        return { key: target.key, path: target.path, error: { kind: 'internal', message: error instanceof Error ? error.message : String(error) } };
      } finally {
        await lease.dispose().catch(() => {});
      }
    }),
  );
  const result: FanoutResult = {
    workspaces: settled.filter((r): r is FanoutEntry => 'value' in r),
    skipped: settled.filter((r): r is FanoutSkip => 'error' in r),
  };
  return { ok: true, value: result };
};

export const dispatchRpc = async (request: RpcRequest, provide: (root: string) => Promise<SurfaceLease>, ctx: RpcContext, options: DispatchOptions = {}): Promise<RpcOutcome> => {
  if (request.v !== PROTOCOL_VERSION) return fail('contract_mismatch', `protocol version ${request.v} unsupported, expected ${PROTOCOL_VERSION}`);
  const entry = VERB_TABLE[request.method];
  if (entry === undefined) return fail('method_unknown', `unknown method: ${request.method}`);

  const raw: unknown = request.params ?? {};
  if (entry.params !== undefined && !Value.Check(entry.params, raw)) {
    const first = Value.Errors(entry.params, raw)[0];
    const detail = first ? `${first.instancePath || 'params'}: ${first.message}` : 'invalid params';
    return fail('param_invalid', detail);
  }
  const { params, filter } = splitFilter(entry, raw);

  const hasRoot = typeof request.root === 'string' && request.root.trim() !== '';
  if (entry.fanout === true && !hasRoot && options.workspaces !== undefined) {
    let targets: readonly FanoutTarget[];
    try {
      targets = await options.workspaces();
    } catch (error) {
      return errorOutcome(error, 'internal');
    }
    return dispatchFanout(entry, params, filter, targets, provide, ctx);
  }

  let lease: SurfaceLease | undefined;
  if (entry.machine !== true) {
    if (!hasRoot) return fail('root_invalid', 'missing root');
    try {
      lease = await provide(request.root as string);
    } catch (error) {
      // createSurface classifies discovery failures as MessageError; any throw here means the root is unusable.
      return fail('root_invalid', error instanceof Error ? error.message : String(error));
    }
  }

  try {
    return await entry.handler(lease?.surface as TasksSurface, params, ctx);
  } catch (error) {
    return fail('internal', error instanceof Error ? error.message : String(error));
  } finally {
    if (lease !== undefined) await lease.dispose().catch(() => {});
  }
};

/** Frame helper for transports: outcome → response envelope echoing the request id. */
export const rpcResponse = (request: RpcRequest, outcome: RpcOutcome): RpcResponse => ({
  v: PROTOCOL_VERSION,
  ...(request.id === undefined ? {} : { id: request.id }),
  ...(outcome.ok ? { ok: true as const, value: outcome.value } : { ok: false as const, error: outcome.error }),
});

export type { RpcWireError };
