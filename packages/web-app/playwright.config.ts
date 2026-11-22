import { defineConfig } from "@playwright/test";
import { ensureWorkspace } from "./e2e/workspace";

// The e2e run needs a built app and a tk web serving it:
//   bun run --filter @tasks/web-app build && bun run --filter @tasks/web-app e2e
// The config creates a temp workspace (two ready-to-review tasks with evidence) and starts `tk web` on a spare
// port over it, from this repo's source; it never touches the default port. To aim at a running server instead,
// set TK_E2E_URL (the flows then need TK_E2E_WORKSPACE-less data: only the smoke test runs against it).
const external = process.env["TK_E2E_URL"];
const port = Number(process.env["TK_E2E_PORT"] ?? 21981);

const workspace = external === undefined ? ensureWorkspace() : null;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  workers: 1,
  use: { baseURL: external ?? `http://localhost:${port}` },
  ...(workspace !== null
    ? { webServer: { command: `bun ../web/src/main.ts ${workspace.root} --port ${port}`, url: `http://localhost:${port}/api/status`, reuseExistingServer: false, timeout: 30_000, env: { TK_STATE_DIR: workspace.state } } }
    : {}),
});
