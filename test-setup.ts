// Keep every test (including spawned `tk` children, which inherit process.env)
// away from the real machine-level workspace registry.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Same for the per-user daemon: socket dir (short path: unix sockets cap ~104 bytes) and tk web port.
process.env["TK_RUNTIME_DIR"] ??= mkdtempSync(join(tmpdir(), "tkr-"));
if (process.env["TK_WEB_PORT"] === undefined) { const probe = Bun.serve({ port: 0, fetch: () => new Response() }); process.env["TK_WEB_PORT"] = String(probe.port); void probe.stop(true); }
process.env["TK_STATE_DIR"] ??= mkdtempSync(join(tmpdir(), "tk-state-"));

// Bun.spawn/spawnSync called without `env` hand the child the process's
// *original* environment, not runtime assignments to `process.env` — so the
// assignment above never reached those children, and they wrote the real
// registry. Default `env` to the live `process.env` so every spawned tk child
// inherits TK_STATE_DIR.
for (const name of ["spawn", "spawnSync"] as const) {
  const original = Bun[name].bind(Bun) as (...args: unknown[]) => unknown;
  (Bun as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
    const last = args[args.length - 1];
    if (typeof last === "object" && last !== null && !Array.isArray(last)) {
      if ((last as { env?: unknown }).env === undefined) args[args.length - 1] = { ...last, env: process.env };
    } else if (Array.isArray(args[0])) {
      args.push({ env: process.env });
    }
    return original(...args);
  };
}
