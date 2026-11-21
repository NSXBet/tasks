/**
 * The built new app (`packages/web-app/dist`), embedded for release binaries.
 *
 * Source runs leave this empty and `server.ts` reads `packages/web-app/dist`
 * from disk. The release workflow runs `bun run --filter @tasks/web-app build`
 * and then `bun run --filter @tasks/web-app embed`, which rewrites this file
 * with one `import … with { type: "file" }` per built file so `bun build
 * --compile` carries them inside the binary. Keys are the served URL paths.
 */
export const embeddedApp: Readonly<Record<string, string>> = {};
