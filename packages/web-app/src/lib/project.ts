/** Project addressing (W10): the project key lives in the page address as `/p/<key>/…`. */

const PROJECT_PATH = /^\/p\/([^/]+)/;

/** The project key in a page path, or null (`/`, `/review`, `/inbox`, `/legacy/…`). */
export const projectFromPath = (pathname: string): string | null => {
  const match = PROJECT_PATH.exec(pathname);
  if (match === null) return null;
  try { return decodeURIComponent(match[1]!); } catch { return match[1]!; }
};

/** `/p/<key>/tasks/<id>`: where a task lives. */
export const taskPath = (project: string, id: string): string =>
  `/p/${encodeURIComponent(project)}/tasks/${encodeURIComponent(id)}`;

/** The same task on the legacy page (full task view until the rewrite moves it over). */
export const legacyTaskPath = (id: string): string => `/legacy/tasks/${encodeURIComponent(id)}`;

/** Other projects a `?review=<key>:<id>,…` bundle names: the page watches them too. */
export const projectsFromSearch = (search: string): readonly string[] => {
  const value = new URLSearchParams(search).get("review");
  if (value === null) return [];
  const keys = new Set<string>();
  for (const entry of value.split(",")) {
    const colon = entry.trim().indexOf(":");
    if (colon > 0) keys.add(entry.trim().slice(0, colon));
  }
  return [...keys];
};

/** `/p/<key>/tasks/<id>/diff[?file=]`: the full-page diff review. */
export const diffPath = (project: string, id: string, file?: string): string =>
  withReview(`${taskPath(project, id)}/diff${file !== undefined && file !== "" ? `?file=${encodeURIComponent(file)}` : ""}`);

/** `/p/<key>/tasks/<id>/file?path=` (code or doc) or `?evidence=<ev-id>`: the artifact views. */
export const filePath = (project: string, id: string, target: { readonly path: string } | { readonly evidence: string }): string =>
  withReview(`${taskPath(project, id)}/file?${"path" in target ? `path=${encodeURIComponent(target.path)}` : `evidence=${encodeURIComponent(target.evidence)}`}`);

/** The `?review=` bundle of the page address, or undefined (inventory 1: every in-app link carries it). */
export const currentBundle = (): string | undefined => {
  if (typeof location === "undefined") return undefined;
  const value = new URLSearchParams(location.search).get("review");
  return value === null || value === "" ? undefined : value;
};

/** Appends the current page's `?review=` bundle to an in-app address, so the TASKS column keeps its review queue. */
export const withReview = (url: string): string => {
  const bundle = currentBundle();
  if (bundle === undefined) return url;
  return `${url}${url.includes("?") ? "&" : "?"}review=${encodeURIComponent(bundle).replace(/%2C/g, ",").replace(/%3A/g, ":")}`;
};

/** `/p/<key>/review`: the review entry of a project (redirects to the diff page of a reviewable task). */
export const reviewPath = (project: string | null): string => (project === null ? "/review" : `/p/${encodeURIComponent(project)}/review`);
