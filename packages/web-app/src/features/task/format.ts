export const STATUS_DOT: Readonly<Record<string, string>> = {
  open: "bg-sky-500",
  in_progress: "bg-amber-500",
  "ready-to-review": "bg-violet-500",
  approved: "bg-emerald-500",
  rejected: "bg-red-500",
  closed: "bg-emerald-700",
  archived: "bg-neutral-400",
};

/** `age()` of the legacy page: 12s, 4m, 3h, 2d. */
export const age = (iso: string | null | undefined, now: number = Date.now()): string => {
  if (iso === null || iso === undefined || iso === "") return "";
  const s = Math.max(1, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${Math.floor(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};

export const isImage = (mime: string): boolean => mime.startsWith("image/");

/** `/api/issue/<id>/blob/<ref>`: the one non-verb URL (blobs stay a plain route); the project rides as `?project=` since an `<img>` cannot send a header. */
export const blobUrl = (project: string, issueId: string, ref: string): string =>
  `/api/issue/${encodeURIComponent(issueId)}/blob/${encodeURIComponent(ref)}?project=${encodeURIComponent(project)}`;

/** The task's changeset base and worktree from its record, as the head chips show them. */
export const reviewable = (issue: { readonly branch: string | null; readonly metadata: Readonly<Record<string, unknown>> }): boolean => {
  const changeset = issue.metadata["changeset"];
  const base = typeof changeset === "object" && changeset !== null ? (changeset as { base?: unknown }).base : undefined;
  return typeof base === "string" && base !== "" && issue.branch !== null && issue.branch !== "";
};

export const metaString = (metadata: Readonly<Record<string, unknown>>, key: string): string | null => {
  const value = metadata[key];
  return typeof value === "string" && value !== "" ? value : null;
};

export const changesetBase = (metadata: Readonly<Record<string, unknown>>): string | null => {
  const changeset = metadata["changeset"];
  const base = typeof changeset === "object" && changeset !== null ? (changeset as { base?: unknown }).base : undefined;
  return typeof base === "string" && base !== "" ? base : null;
};
