import { connectDaemon, connectOrSpawn, type RpcClient } from "@tasks/daemon";
import type { Issue } from "@tasks/domain";
import { crossProjectHandoff, crossProjectReviewLink, qualifiedTaskId, sessionReviewRefs, type Handoff, type ProjectTaskRef } from "@tasks/domain";
import { mergeFanoutLists, type FanoutEnvelope, type ProjectItem } from "@tasks/surface";
import { booleanFlag, stringFlag, type ParsedArgs } from "./args.js";
import { dim, formatAllProjects, formatMarkdown, issueWire, output, type ProjectRow } from "./presentation.js";

/** Commands that accept `--all-projects` / `-A`. */
export const ALL_PROJECTS_COMMANDS: ReadonlySet<string> = new Set(["list", "ready", "search", "blocked"]);

/** A rootless daemon client: the running daemon, or a freshly spawned one. Never stamps a root. */
export async function connectRootless(spawnFrom: string): Promise<RpcClient> {
  const running = await connectDaemon();
  if (running !== null) return running;
  const spawner = await connectOrSpawn(spawnFrom);
  spawner.close();
  const client = await connectDaemon(3000);
  if (client === null) throw new Error("daemon unavailable: could not reach the tk daemon after starting it");
  return client;
}

/** One rootless fan-out call (see rpc.md, Cross-workspace fan-out). */
export async function fanout<T>(client: RpcClient, method: string, params: Record<string, unknown> = {}): Promise<FanoutEnvelope<T>> {
  return await client.call(method, params) as FanoutEnvelope<T>;
}

const DATE_FIELDS = ["createdAt", "updatedAt", "startedAt", "closedAt", "dueAt", "deferUntil"] as const;
const reviveDate = (value: unknown): unknown => (typeof value === "string" ? new Date(value) : value);

/** Daemon JSON back to an `Issue` (dates are ISO strings on the wire), so `issueWire` and the formatters apply unchanged. */
export function reviveIssue(raw: Record<string, unknown>): Issue {
  const copy: Record<string, unknown> = { ...raw };
  for (const field of DATE_FIELDS) copy[field] = reviveDate(copy[field]);
  const edges = Array.isArray(copy["dependencies"]) ? copy["dependencies"] : [];
  copy["dependencies"] = edges.map((edge: Record<string, unknown>) => ({ ...edge, createdAt: reviveDate(edge["createdAt"]) }));
  const comments = Array.isArray(copy["comments"]) ? copy["comments"] : [];
  copy["comments"] = comments.map((comment: Record<string, unknown>) => ({ ...comment, createdAt: reviveDate(comment["createdAt"]) }));
  return copy as unknown as Issue;
}

/** The ListOptions the daemon's `issue.list` understands, from the CLI's list filters. */
function listParams(args: ParsedArgs, status: string | undefined): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  if (status !== undefined) params["status"] = status;
  for (const name of ["parent", "assignee", "type", "label", "sprint"] as const) { const value = stringFlag(args, name); if (value !== undefined) params[name] = value; }
  const priority = stringFlag(args, "priority"); if (priority !== undefined) params["priority"] = Number(priority);
  const limit = stringFlag(args, "limit"); if (limit !== undefined) params["limit"] = Number(limit);
  if (booleanFlag(args, "archived")) params["archived"] = true;
  return params;
}

/** `issue.ready` takes no filters on the wire, so the CLI's filters apply to its merged rows. */
function readyFilter(args: ParsedArgs): (issue: Issue) => boolean {
  const parent = stringFlag(args, "parent"); const assignee = stringFlag(args, "assignee"); const type = stringFlag(args, "type"); const label = stringFlag(args, "label"); const priority = stringFlag(args, "priority");
  return (issue) => (parent === undefined || issue.parentId === parent) && (assignee === undefined || issue.assignee === assignee) && (type === undefined || issue.type === type)
    && (label === undefined || issue.labels.includes(label)) && (priority === undefined || issue.priority === Number(priority));
}

export interface AllProjectsDeps {
  readonly args: ParsedArgs;
  readonly command: string;
  readonly start: string;
  readonly json: boolean;
  readonly markdown: boolean;
  readonly status: string | undefined;
  readonly fail: (message: string) => never;
}

/**
 * `tk list|ready|search|blocked --all-projects`: the daemon fans the read verb
 * out over every registered workspace; `mergeFanoutLists` flattens and tags the
 * rows (project, qualifiedId). No merging logic lives here.
 */
export async function runAllProjects(deps: AllProjectsDeps): Promise<void> {
  const { args, command, json, markdown } = deps;
  let method: string; let params: Record<string, unknown> = {}; let text: string | undefined;
  if (command === "list") { method = "issue.list"; params = listParams(args, deps.status); }
  else if (command === "ready") { method = "issue.ready"; const limit = stringFlag(args, "limit"); if (limit !== undefined) params = { limit: Number(limit) }; }
  else if (command === "blocked") method = "issue.blocked";
  else { method = "issue.search"; text = args.positionals.slice(1).join(" ").trim() || deps.fail("search requires text"); params = { text }; }
  const client = await connectRootless(deps.start).catch((error: unknown) => deps.fail(`tk ${command} --all-projects: ${error instanceof Error ? error.message : String(error)}`));
  let merged;
  try { merged = mergeFanoutLists(await fanout<readonly Record<string, unknown>[] & readonly { id: string }[]>(client, method, params)); } finally { client.close(); }
  const keep = command === "ready" ? readyFilter(args) : () => true;
  const rows: ProjectItem<Issue>[] = [];
  for (const item of merged.items) {
    const issue = reviveIssue(item as unknown as Record<string, unknown>);
    if (keep(issue)) rows.push({ ...issue, project: item.project, qualifiedId: item.qualifiedId });
  }
  if (merged.skipped.length > 0) {
    const names = merged.skipped.map((s) => `${s.key} (${s.error.message})`).join("; ");
    process.stderr.write(`${dim(`warning: skipped ${merged.skipped.length} project${merged.skipped.length === 1 ? "" : "s"}: ${names}`)}\n`);
  }
  const value = {
    items: rows.map((row) => ({ ...issueWire(row), project: row.project, qualifiedId: row.qualifiedId })),
    skipped: merged.skipped,
  };
  if (json) output(value, true);
  else if (markdown) process.stdout.write(formatMarkdown({ ...value, items: value.items.map((item) => ({ ...item, id: item.qualifiedId })) }, false));
  else console.log(formatAllProjects(command as "list", rows as readonly ProjectRow[], text));
}

/** Registry-key plus id of every task of `refs`, checked to exist; fails naming each unknown one. */
export async function verifyProjectTasks(client: RpcClient, refs: readonly ProjectTaskRef[], fail: (message: string) => never): Promise<void> {
  const keys = [...new Set(refs.map((ref) => ref.key))];
  const result = await fanout<readonly { id: string }[]>(client, "views.all", { workspaces: keys });
  if (result.skipped.length > 0) fail(`cannot read project${result.skipped.length === 1 ? "" : "s"}: ${result.skipped.map((s) => `${s.key} (${s.error.message})`).join("; ")}`);
  const known = new Map(result.workspaces.map((ws) => [ws.key, new Set(ws.value.map((issue) => issue.id))] as const));
  const unknown = refs.filter((ref) => known.get(ref.key)?.has(ref.id) !== true).map(qualifiedTaskId);
  if (unknown.length > 0) fail(`unknown task id${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}`);
}

/**
 * The handoff for a session's ready-to-review tasks across projects. `local`
 * are the current project's tasks (read in-process, so a just-finished task is
 * always seen); other projects come from the running daemon (never spawned
 * here). Plain handoff when everything is in one project, qualified otherwise.
 */
export async function sessionHandoffAcrossProjects(deps: {
  readonly session: string;
  readonly currentKey: string;
  readonly local: readonly Issue[];
  readonly plain: () => Handoff | null;
  readonly webBase: string;
}): Promise<Handoff | null> {
  const client = await connectDaemon();
  if (client === null) return deps.plain();
  let others: readonly { key: string; issues: readonly Issue[] }[] = [];
  try {
    const result = await fanout<readonly Record<string, unknown>[]>(client, "views.all", {});
    others = result.workspaces.filter((ws) => ws.key !== deps.currentKey).map((ws) => ({ key: ws.key, issues: ws.value.map(reviveIssue) }));
  } catch { return deps.plain(); } finally { client.close(); }
  const refs = sessionReviewRefs([{ key: deps.currentKey, issues: deps.local }, ...others], deps.session);
  if (new Set(refs.map((ref) => ref.key)).size <= 1) return deps.plain();
  return crossProjectHandoff(refs, deps.webBase);
}

export { crossProjectReviewLink };
