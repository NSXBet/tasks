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
