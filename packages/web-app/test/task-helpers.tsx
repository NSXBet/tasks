import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { render } from "@testing-library/react";
import { vi } from "vitest";
import { createAppRouter } from "../src/router";
import { useTaskUi } from "../src/features/task/ui-store";
import { useToasts } from "../src/store/toast";

export const KEY = "tasks-a1b2c3";

export const issue = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, title: `Title of ${id}`, description: "", status: "open", branch: null, metadata: {}, attachments: [], updatedAt: "2026-11-21T10:00:00.000Z",
  dependencies: [], comments: [], ...over,
});

export const blob = (id: string, name = `${id}.png`, mime = "image/png"): Record<string, unknown> => ({ kind: "blob", id, name, mime });

export const reviewable = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> =>
  issue(id, { status: "ready-to-review", branch: `tk/${id}`, metadata: { worktree: `/repo/.worktrees/tasks-${id}`, changeset: { base: "abcdef1234567" }, agent_session: "s1", agent_harness: "omp", finished_at: "2026-11-21T10:30:00.000Z" }, attachments: [blob("ev-aaaaaa", "before.png"), blob("ev-bbbbbb", "after.png")], ...over });

export const taskview = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  stats: [], changes: [], minimap: [], artifacts: { counts: {}, groups: [] },
  evidence: [{ id: "ev-aaaaaa", name: "before.png", mime: "image/png", kind: "before" }, { id: "ev-bbbbbb", name: "after.png", mime: "image/png", kind: "after" }],
  sessions: [],
  workspace: { branch: "tk/x", base: "abcdef1234567", worktree: "/repo/.worktrees/tasks-x", worktreeLabel: ".worktrees/tasks-x", host: "box", dirty: 2, pr: null },
  comments: { counts: { total: 0, open: 0, sent: 0, resolved: 0, dismissed: 0, unresolved: 0, label: "0 open · 0 ✓" }, rows: [] },
  ...over,
});

export interface Call { readonly method: string; readonly params: Record<string, unknown>; readonly project: string }

/** A fake `/api/rpc`: handlers by verb name; a handler may throw to answer an error. */
export const fakeRpc = (handlers: Record<string, (params: Record<string, unknown>, project: string) => unknown>) => {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { method: string; params: Record<string, unknown> };
    const project = (init.headers as Record<string, string>)["x-tk-project"] ?? "";
    calls.push({ method: body.method, params: body.params, project });
    const handler = handlers[body.method];
    if (handler === undefined) return new Response(JSON.stringify({ v: 2, ok: false, error: { kind: "not_found", message: `no handler ${body.method}` } }), { status: 404 });
    try {
      return new Response(JSON.stringify({ v: 2, ok: true, value: handler(body.params, project) }));
    } catch (cause) {
      return new Response(JSON.stringify({ v: 2, ok: false, error: { kind: "validation", message: cause instanceof Error ? cause.message : "failed" } }), { status: 400 });
    }
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock, of: (method: string) => calls.filter((call) => call.method === method) };
};

export const board = (issues: readonly Record<string, unknown>[]) => ({ issues, actor: "yuri", now: "2026-11-21T11:00:00.000Z", sprints: [], activeSprint: null, harnesses: [] });

export const mount = async (path: string) => {
  useTaskUi.setState({ railTab: "changes", changesFilter: "all", modeBundle: "", mode: "review", evidenceDraft: { key: "", text: "" }, commitFor: null, commitDraft: "" });
  useToasts.setState({ items: [] });
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter(history);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  return { router, client, history, ...view };
};
