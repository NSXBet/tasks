import { create } from "zustand";

/** Screen state of List, Board, Insights (W3): the status filter, the search text and the new-issue dialog. */
interface ViewsState {
  readonly filter: string;
  readonly query: string;
  /** The new-issue dialog: `null` closed, else the preset status (the board's column `+`). */
  readonly newIssue: { readonly status: string } | null;
  readonly setFilter: (filter: string) => void;
  readonly setQuery: (query: string) => void;
  readonly openNew: (status?: string) => void;
  readonly closeNew: () => void;
}

export const useViews = create<ViewsState>((set) => ({
  filter: "all",
  query: "",
  newIssue: null,
  setFilter: (filter) => set({ filter }),
  setQuery: (query) => set({ query }),
  openNew: (status = "open") => set({ newIssue: { status } }),
  closeNew: () => set({ newIssue: null }),
}));
