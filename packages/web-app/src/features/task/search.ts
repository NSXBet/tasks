/** The task view's URL state: `?tab=diff|comments` (none = Evidence), `?evidence=<ev id>`, `?review=<bundle>`. */
export type MainTab = "evidence" | "diff" | "comments";
export const MAIN_TABS: readonly MainTab[] = ["evidence", "diff", "comments"];

export interface TaskSearch {
  readonly tab?: "diff" | "comments" | undefined;
  readonly evidence?: string | undefined;
  readonly review?: string | undefined;
}

export const validateTaskSearch = (raw: Record<string, unknown>): TaskSearch => {
  const text = (value: unknown): string | undefined => (typeof value === "string" || typeof value === "number") && String(value) !== "" ? String(value) : undefined;
  const tab = raw["tab"];
  return {
    tab: tab === "diff" || tab === "comments" ? tab : undefined,
    evidence: text(raw["evidence"]),
    review: text(raw["review"]),
  };
};

export const mainTabOf = (search: TaskSearch): MainTab => search.tab ?? "evidence";

/** Search for a link to `tab` (and an image), carrying the bundle. Evidence is the default and stays out of the URL. */
export const tabSearch = (search: TaskSearch, tab: MainTab, evidence?: string): TaskSearch => ({
  tab: tab === "evidence" ? undefined : tab,
  evidence: tab === "evidence" ? evidence : undefined,
  review: search.review,
});
