import { PROTOCOL_VERSION, verbNames } from "@tasks/rpc";
import { describe, expect, it, vi } from "vitest";
import { CONTRACT_METHODS, PROJECT_HEADER, rpc, RpcError } from "../src/lib/rpc";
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

  it("only names verbs the server really has", () => {
    const known = new Set(verbNames());
    for (const method of CONTRACT_METHODS) expect(known.has(method), method).toBe(true);
  });

  it("keys queries by project first so one prefix invalidates a whole project", () => {
    expect(rpcKey("p-1", "issue.show", { id: "a" })).toEqual(["rpc", "p-1", "issue.show", { id: "a" }]);
    expect(rpcKey(undefined, "board.get")).toEqual(["rpc", "", "board.get"]);
  });
});
