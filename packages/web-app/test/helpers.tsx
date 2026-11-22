import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { vi } from "vitest";
import type { ReactElement } from "react";

export interface RpcCall { readonly method: string; readonly params: Record<string, unknown>; readonly project: string | null }
export type Handler = (params: Record<string, unknown>, project: string | null) => unknown;

/** Stubs `fetch` for `/api/rpc`: `handlers[method](params)` is the value, a thrown `{kind, message}` is the wire error. */
export const stubRpc = (handlers: Record<string, Handler>) => {
  const calls: RpcCall[] = [];
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { method: string; params: Record<string, unknown> };
    const project = ((init?.headers ?? {}) as Record<string, string>)["x-tk-project"] ?? null;
    calls.push({ method: body.method, params: body.params, project });
    const handler = handlers[body.method];
    if (handler === undefined) return new Response(JSON.stringify({ v: 2, ok: false, error: { kind: "unknown_method", message: body.method } }), { status: 404 });
    try {
      return new Response(JSON.stringify({ v: 2, ok: true, value: handler(body.params, project) }));
    } catch (cause) {
      const e = cause as { kind?: string; message?: string };
      return new Response(JSON.stringify({ v: 2, ok: false, error: { kind: e.kind ?? "runtime", message: e.message ?? "failed" } }), { status: 400 });
    }
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, of: (method: string) => calls.filter((call) => call.method === method) };
};

export const withClient = (ui: ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  return { ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>), client };
};

export const thread = (over: Record<string, unknown> = {}) => ({
  id: "th-1",
  resolved: false,
  status: "open",
  filePath: "a.txt",
  line: 2,
  side: "new",
  comments: [{ id: "c-1", body: "[review new:2] rename this", author: "yuri", createdAt: new Date().toISOString() }],
  ...over,
});

export const counts = (threads: { status: string }[]) => {
  const n = (s: string) => threads.filter((t) => t.status === s).length;
  const open = n("open"), sent = n("sent"), resolved = n("resolved");
  return { total: threads.length, open, sent, resolved, dismissed: n("dismissed"), unresolved: open + sent, label: `${open + sent} open · ${resolved} ✓` };
};

export const threadList = (threads: ReturnType<typeof thread>[]) => ({
  threads,
  allResolved: threads.length > 0 && threads.every((t) => t.status === "resolved" || t.status === "dismissed"),
  counts: counts(threads),
});

export const PATCH = [
  "diff --git a/a.txt b/a.txt",
  "index 111..222 100644",
  "--- a/a.txt",
  "+++ b/a.txt",
  "@@ -1,2 +1,3 @@",
  " one",
  "-two",
  "+TWO",
  "+three",
  "diff --git a/src/b.ts b/src/b.ts",
  "new file mode 100644",
  "index 0000000..333",
  "--- /dev/null",
  "+++ b/src/b.ts",
  "@@ -0,0 +1 @@",
  "+export const b = 1;",
  "",
].join("\n");

export const payload = (over: Record<string, unknown> = {}) => ({
  id: "tk-1",
  branch: "tk/tk-1",
  worktree: "/w/repo-tk-1",
  base: "abc1234",
  head: "def5678",
  commits: [{ sha: "def5678", subject: "change" }],
  files: [{ path: "a.txt", status: "M" }, { path: "src/b.ts", status: "A" }],
  counts: { additions: 3, deletions: 1 },
  patch: PATCH,
  patchError: null,
  evidence: [
    { id: "ev-aaaaaa", name: "one.png", mime: "image/png", kind: "after" },
    { id: "ev-bbbbbb", name: "two.png", mime: "image/png", kind: null },
  ],
  ...over,
});
