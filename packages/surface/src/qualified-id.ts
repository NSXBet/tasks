/**
 * `<key>:<id>`: the qualified task id format, dependency-free so browser code
 * (the web app's Inbox, through `fanout.ts`) can import it. Parsing and
 * resolving against the registry live in `qualified.ts`.
 */
export const formatQualifiedId = (key: string, id: string): string => `${key}:${id}`;
