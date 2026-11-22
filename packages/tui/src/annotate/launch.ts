/**
 * `tk-tui annotate <file|task> [--task <id>]` → the annotator's deep link.
 *
 * - A task id opens its description: `tk://annotate/<id>`.
 * - A file inside a task's worktree opens that file for that task:
 *   `tk://annotate/<id>?file=<path relative to the worktree>`.
 * - Any other file needs `--task <id>` (its notes land on that task); the
 *   path is then taken relative to the task's worktree, else the workspace.
 */
import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

interface IssueLike {
  readonly id: string;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export type AnnotateLaunch = { readonly ok: true; readonly link: string } | { readonly ok: false; readonly error: string };

const inside = (dir: string, file: string): string | null => {
  const rel = relative(dir, file);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) ? rel.split(sep).join("/") : null;
};

const worktreeOf = (issue: IssueLike): string | null => (typeof issue.metadata["worktree"] === "string" && issue.metadata["worktree"] !== "" ? issue.metadata["worktree"] : null);

const link = (id: string, file: string | null): string => `tk://annotate/${encodeURIComponent(id)}${file === null ? "" : `?file=${encodeURIComponent(file)}`}`;

export const annotateLaunch = (input: {
  readonly arg: string | undefined;
  readonly task: string | null;
  readonly issues: readonly IssueLike[];
  /** The workspace root. */
  readonly root: string;
  readonly cwd: string;
}): AnnotateLaunch => {
  const { arg, task, issues, root, cwd } = input;
  if (arg === undefined || arg === "") return { ok: false, error: "usage: tk-tui annotate <file|task> [--task <id>]" };
  const byId = issues.find((issue) => issue.id === arg);
  const absolute = resolve(cwd, arg);
  if (byId !== undefined && !existsSync(absolute)) return { ok: true, link: link(byId.id, null) };
  if (!existsSync(absolute)) return { ok: false, error: `no such task or file: ${arg}` };
  const real = realpathSync(absolute);
  const within = (dir: string, file: string): string | null => inside(dir, file) ?? (existsSync(dir) ? inside(realpathSync(dir), real) : null);
  if (task !== null) {
    const issue = issues.find((candidate) => candidate.id === task);
    if (issue === undefined) return { ok: false, error: `unknown task ${task}` };
    const worktree = worktreeOf(issue);
    const rel = (worktree === null ? null : within(worktree, absolute)) ?? within(root, absolute);
    return rel === null ? { ok: false, error: `${arg} is outside the task's worktree and the workspace` } : { ok: true, link: link(issue.id, rel) };
  }
  for (const issue of issues) {
    const worktree = worktreeOf(issue);
    const rel = worktree === null ? null : within(worktree, absolute);
    if (rel !== null) return { ok: true, link: link(issue.id, rel) };
  }
  return { ok: false, error: `${arg} is not in a task's worktree; name the task its notes land on: tk-tui annotate ${arg} --task <id>` };
};

/** The task `session` most recently finished (`tk finish --session`: `agent_session` + `finished_at` on the record), or null. */
export const taskFinishedBy = (issues: readonly IssueLike[], session: string): string | null => {
  let best: { id: string; at: string } | null = null;
  for (const issue of issues) {
    if (issue.metadata["agent_session"] !== session) continue;
    const at = typeof issue.metadata["finished_at"] === "string" ? issue.metadata["finished_at"] : "";
    if (best === null || at > best.at) best = { id: issue.id, at };
  }
  return best === null ? null : best.id;
};

/** Link parts that stand for "not chosen yet": the picker / the task resolved from the session. */
export const NO_TASK = "_";
export const PICK_SESSION = "-";

/**
 * `tk-tui annotate --last [--session <sid>] [--task <id>]` → `tk://annotate/<task|_>?last=<session|->`.
 * A session is validated, and its task (the given one, else the one it most
 * recently finished) must exist, up front; without a session the picker asks
 * (a task given now is kept for whichever session is picked).
 */
export const lastReplyLaunch = (input: {
  readonly session: string | null;
  readonly task: string | null;
  readonly issues: readonly IssueLike[];
}): AnnotateLaunch => {
  const { session, task, issues } = input;
  if (task !== null && !issues.some((issue) => issue.id === task)) return { ok: false, error: `unknown task ${task}` };
  if (session === null) return { ok: true, link: `tk://annotate/${encodeURIComponent(task ?? NO_TASK)}?last=${PICK_SESSION}` };
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(session)) return { ok: false, error: `not a session id: ${session}` };
  const target = task ?? taskFinishedBy(issues, session);
  if (target === null) return { ok: false, error: `session ${session} has not finished a task; name the task its notes land on: tk-tui annotate --last --session ${session} --task <id>` };
  return { ok: true, link: `tk://annotate/${encodeURIComponent(target)}?last=${encodeURIComponent(session)}` };
};
