import { create } from "zustand";

/**
 * Screen state of the task view (W3): what only the browser knows. The URL owns
 * the tab, the evidence pick and the bundle; this holds the rail tab, the
 * CHANGES filter, the REVIEW/ALL toggle and the drafts, which survive refreshes
 * and task switches within the page.
 */
export type RailTab = "sessions" | "changes" | "workspace" | "minimap";

interface TaskUiState {
  readonly railTab: RailTab;
  readonly changesFilter: "all" | "review";
  /** The bundle (raw `?review=` string) the toggle belongs to; another bundle resets it to REVIEW. */
  readonly modeBundle: string;
  readonly mode: "review" | "all";
  /** The Evidence comment box's draft, for one task + image; another image starts empty (inventory item 25). */
  readonly evidenceDraft: { readonly key: string; readonly text: string };
  readonly commitFor: string | null;
  readonly commitDraft: string;
  readonly setRailTab: (tab: RailTab) => void;
  readonly setChangesFilter: (filter: "all" | "review") => void;
  readonly setMode: (bundle: string, mode: "review" | "all") => void;
  readonly setEvidenceDraft: (key: string, text: string) => void;
  readonly setCommit: (commitFor: string | null, draft?: string) => void;
  readonly setCommitDraft: (draft: string) => void;
}

export const useTaskUi = create<TaskUiState>((set) => ({
  railTab: "changes",
  changesFilter: "all",
  modeBundle: "",
  mode: "review",
  evidenceDraft: { key: "", text: "" },
  commitFor: null,
  commitDraft: "",
  setRailTab: (railTab) => set({ railTab }),
  setChangesFilter: (changesFilter) => set({ changesFilter }),
  setMode: (modeBundle, mode) => set({ modeBundle, mode }),
  setEvidenceDraft: (key, text) => set({ evidenceDraft: { key, text } }),
  setCommit: (commitFor, draft = "") => set({ commitFor, commitDraft: draft }),
  setCommitDraft: (commitDraft) => set({ commitDraft }),
}));

/** The effective REVIEW/ALL mode for a bundle: REVIEW until the user toggles it for that same bundle. */
export const modeFor = (state: Pick<TaskUiState, "modeBundle" | "mode">, bundle: string | undefined): "review" | "all" =>
  bundle !== undefined && state.modeBundle === bundle ? state.mode : "review";

export const draftFor = (state: Pick<TaskUiState, "evidenceDraft">, key: string): string => (state.evidenceDraft.key === key ? state.evidenceDraft.text : "");
