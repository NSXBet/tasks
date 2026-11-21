import { PROTOCOL_VERSION } from "@tasks/rpc";
import { describe, expect, it, vi } from "vitest";
import type { VerbResult } from "@tasks/rpc/types";
import { PROJECT_HEADER, rpc, RpcError, type RpcParams, type RpcResult } from "../src/lib/rpc";
import { rpcKey } from "../src/lib/queries";

const reply = (body: unknown, status = 200): typeof fetch =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("rpc client", () => {
  it("posts the envelope to /api/rpc with the project header and returns the value", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ v: PROTOCOL_VERSION, ok: true, value: { id: "tk-1", title: "T" } })));
    const value = await rpc("issue.show", { id: "tk-1" }, { project: "tasks-abc123", fetch: fetchMock as unknown as typeof fetch });
    expect(value).toEqual({ id: "tk-1", title: "T" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/rpc");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)[PROJECT_HEADER]).toBe("tasks-abc123");
    expect(JSON.parse(String(init.body))).toEqual({ v: PROTOCOL_VERSION, method: "issue.show", params: { id: "tk-1" } });
  });

  it("omits the project header without a project (the server falls back to its active workspace)", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, value: {} })));
    await rpc("board.get", {}, { fetch: fetchMock as unknown as typeof fetch });
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.headers).not.toHaveProperty(PROJECT_HEADER);
  });

  it("turns a wire error into an RpcError carrying kind and status", async () => {
    const failing = reply({ error: { kind: "project_unknown", message: "no such project" } }, 404);
    await expect(rpc("issue.show", { id: "x" }, { project: "nope", fetch: failing })).rejects.toMatchObject({
      name: "RpcError", kind: "project_unknown", status: 404, message: "no such project",
    });
    await expect(rpc("issue.show", { id: "x" }, { fetch: failing })).rejects.toBeInstanceOf(RpcError);
  });

  it("infers per-verb params and results from the verb table (type-level)", () => {
    type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
    const showParams: Equal<RpcParams<"issue.show">, { id: string }> = true;
    const showTitle: RpcResult<"issue.show"> extends { title: unknown } ? true : never = true;
    // Fan-out verbs: rooted is the plain list, rootless is the envelope.
    const rooted: RpcResult<"issue.list"> extends readonly unknown[] ? true : never = true;
    const rootless: VerbResult<"issue.list", "rootless"> extends { workspaces: readonly unknown[]; skipped: readonly unknown[] } ? true : never = true;
    // @ts-expect-error an unknown verb is not a method
    const unknownVerb: RpcParams<"issue.nope"> = {};
    // @ts-expect-error params are checked per verb
    void (() => rpc("issue.show", { idd: "x" }));
    expect([showParams, showTitle, rooted, rootless, unknownVerb]).toBeTruthy();
  });

  it("keys queries by project first so one prefix invalidates a whole project", () => {
    expect(rpcKey("p-1", "issue.show", { id: "a" })).toEqual(["rpc", "p-1", "issue.show", { id: "a" }]);
    expect(rpcKey(undefined, "board.get")).toEqual(["rpc", "", "board.get"]);
  });
});
