import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// `tk web` serves the built app at `/` and the old page under `/legacy/`.
// In dev, Vite owns `/` and forwards everything `tk web` owns to it.
const tkWeb = process.env["TK_WEB_URL"] ?? "http://localhost:21579";
const src = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": src("./src"),
      // Protocol constants only (no node code): the rest of @tasks/rpc is imported as types.
      "@tasks/rpc-protocol": src("../rpc/src/protocol.ts"),
      // The pure review rules (verdict, queue, tally, next-to-review, TASKS rows) have one implementation, in
      // @tasks/domain; this entry point is its dependency-free file (no zod, no server code in the bundle).
      "@tasks/domain/review-record": src("../domain/src/review-record.ts"),
      // The Inbox model (grouping, rows) is shared with the TUI in @tasks/surface; this file and the fan-out
      // helpers it imports are dependency-free (type-only imports otherwise).
      "@tasks/surface/inbox": src("../surface/src/inbox.ts"),
    },
  },
  build: {
    outDir: "dist",
    // `/assets/` belongs to the legacy page's review island; the new app's files live under `/_app/`.
    assetsDir: "_app",
    sourcemap: false,
  },
  server: {
    proxy: {
      "/api": tkWeb,
      "/ws": { target: tkWeb, ws: true },
      "/legacy": tkWeb,
      "/events": tkWeb,
      "/assets": tkWeb,
    },
  },
  test: {
    environment: "jsdom",
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["./test/setup.ts"],
    globals: false,
  },
});
