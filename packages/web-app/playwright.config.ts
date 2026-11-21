import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The smoke run needs a built app and a tk web serving it:
//   bun run --filter @tasks/web-app build && TK_E2E_URL=http://localhost:<port> bun run --filter @tasks/web-app e2e
// Without TK_E2E_URL the config starts `tk web` on a spare port from this repo (source run).
const external = process.env["TK_E2E_URL"];
const port = Number(process.env["TK_E2E_PORT"] ?? 21981);

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  use: { baseURL: external ?? `http://localhost:${port}` },
  ...(external === undefined
    ? { webServer: { command: `bun ../web/src/main.ts ../.. --port ${port}`, url: `http://localhost:${port}/api/status`, reuseExistingServer: true, timeout: 30_000, env: { TK_STATE_DIR: mkdtempSync(join(tmpdir(), "tk-e2e-state-")) } } }
    : {}),
});
