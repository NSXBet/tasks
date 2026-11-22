import { formatQualifiedId } from './qualified-id.js';

/**
 * Fan-out envelope: the value of a rootless call to a `fanout` verb (see rpc.md,
 * "Cross-workspace fan-out"). Declared here, not imported, because `@tasks/rpc`
 * depends on this package; `@tasks/rpc`'s `FanoutResult<unknown>` is structurally
 * assignable to `FanoutEnvelope<unknown>`. `T` is the verb's value type.
 */
export interface FanoutEntry<T = unknown> {
  readonly key: string;
  readonly path: string;
  readonly value: T;
}
export interface FanoutSkipped {
  readonly key: string;
  readonly path: string;
  readonly error: { readonly kind: string; readonly message: string };
}
export interface FanoutEnvelope<T = unknown> {
  readonly workspaces: readonly FanoutEntry<T>[];
  readonly skipped: readonly FanoutSkipped[];
}

/** Which workspace an item came from. */
export interface ProjectRef { readonly key: string; readonly path: string }

/** The minimum a list item needs; every issue (store object or wire JSON) satisfies it. */
export interface FanoutListable {
  readonly id: string;
  readonly updatedAt?: Date | string | number | null;
}

/** An item of a fan-out list verb, tagged with its project and qualified id (`<key>:<id>`). */
export type ProjectItem<I> = I & { readonly project: ProjectRef; readonly qualifiedId: string };

export interface MergedFanout<I> {
  readonly items: readonly ProjectItem<I>[];
  /** Workspaces the daemon could not read, passed through untouched. */
  readonly skipped: readonly FanoutSkipped[];
}

export type FanoutComparator<I> = (a: ProjectItem<I>, b: ProjectItem<I>) => number;

const stamp = (value: Date | string | number | null | undefined): number => {
  if (value === null || value === undefined) return Number.NEGATIVE_INFINITY;
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
};

/** Default order: most recently updated first; items without a usable `updatedAt` last. */
export const byUpdatedDesc = <I extends FanoutListable>(a: ProjectItem<I>, b: ProjectItem<I>): number => {
  const x = stamp(a.updatedAt);
  const y = stamp(b.updatedAt);
  return x === y ? 0 : x > y ? -1 : 1;
};

/**
 * Flatten the grouped result of a list verb (`issue.list`, `issue.ready`,
 * `issue.blocked`, `issue.search`, `issue.query`, `issue.stale`, `issue.orphans`,
 * `views.all`; all return a plain array per workspace) into one list. Each item
 * keeps its fields and gains `project` and `qualifiedId`. The sort is stable:
 * ties keep registry order, then in-workspace order. Pure; `skipped` passes through.
 */
export const mergeFanoutLists = <I extends FanoutListable>(
  result: FanoutEnvelope<readonly I[]>,
  compare: FanoutComparator<I> = byUpdatedDesc,
): MergedFanout<I> => {
  const items: ProjectItem<I>[] = [];
  for (const ws of result.workspaces) {
    const project: ProjectRef = { key: ws.key, path: ws.path };
    for (const item of ws.value) {
      items.push({ ...item, project, qualifiedId: formatQualifiedId(ws.key, item.id) });
    }
  }
  // Array.prototype.sort is stable (ES2019); the explicit index keeps that obvious.
  const order = new Map(items.map((item, i) => [item, i] as const));
  items.sort((a, b) => compare(a, b) || order.get(a)! - order.get(b)!);
  return { items, skipped: result.skipped };
};
