/**
 * Files a release binary must carry because it cannot read them from disk:
 * the built new app (`packages/web-app/dist`) and the legacy page (`app.html`
 * plus its prebuilt review-island bundle).
 *
 * Source runs leave these empty/null and `server.ts` reads `packages/web-app/dist`
 * and `app.html` from disk and builds the island on request (so `--dev` live
 * reload keeps working). The release workflow runs
 * `bun run --filter @tasks/web-app build` and then
 * `bun run --filter @tasks/web-app embed`, which rewrites this file with one
 * `import … with { type: "file" }` per file so `bun build --compile` carries
 * them inside the binary. `embeddedApp` keys are served URL paths.
 */
export const embeddedApp: Readonly<Record<string, string>> = {};

export const embeddedLegacy: { readonly appHtml: string | null; readonly reviewIsland: string | null } = { appHtml: null, reviewIsland: null };
