import { create } from "zustand";

/** Screen state (W3): what only the browser knows. Server data lives in TanStack Query. */
export interface UiState {
  /** State of the `/ws` live channel. */
  readonly connection: "connecting" | "open" | "closed";
  readonly sidebarCollapsed: boolean;
  readonly setConnection: (connection: UiState["connection"]) => void;
  readonly toggleSidebar: () => void;
}

export const useUi = create<UiState>((set) => ({
  connection: "connecting",
  sidebarCollapsed: false,
  setConnection: (connection) => set({ connection }),
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
}));
