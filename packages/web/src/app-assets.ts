/**
 * Files a release binary must carry because it cannot read them from disk:
 * the built app (`packages/web-app/dist`).
 *
 * Source runs leave this empty and `server.ts` reads `packages/web-app/dist`
 * from disk. The release workflow runs
 * `bun run --filter @tasks/web-app build` and then
 * `bun run --filter @tasks/web-app embed`, which rewrites this file with one
 * `import … with { type: "file" }` per file so `bun build --compile` carries
 * them inside the binary. `embeddedApp` keys are served URL paths.
 */
export const embeddedApp: Readonly<Record<string, string>> = {};
