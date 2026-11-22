import { create } from "zustand";

/** Screen state (W3): what only the browser knows. Server data lives in TanStack Query. */
export interface UiState {
  /** State of the `/ws` live channel. */
  readonly connection: "connecting" | "open" | "closed";
  readonly sidebarCollapsed: boolean;
  /** The task the user is on (task view, diff page, file views): what `/review` and the palette act on. */
  readonly selected: { readonly project: string; readonly id: string } | null;
  readonly paletteOpen: boolean;
  readonly stopped: boolean;
  readonly setConnection: (connection: UiState["connection"]) => void;
  readonly toggleSidebar: () => void;
  readonly setSidebar: (collapsed: boolean) => void;
  readonly select: (project: string, id: string) => void;
  readonly setPalette: (open: boolean) => void;
  readonly setStopped: (stopped: boolean) => void;
}

export const SIDEBAR_KEY = "tk.web.sidebar";
const narrow = (): boolean => typeof matchMedia === "function" && matchMedia("(max-width: 900px)").matches;

/** Stored choice (`"0"` open, `"1"` collapsed), else closed on a narrow screen (the drawer) and open otherwise. */
const initialCollapsed = (): boolean => {
  try {
    const stored = localStorage.getItem(SIDEBAR_KEY);
    if (stored === "1") return true;
    if (stored === "0") return false;
  } catch { /* storage blocked */ }
  return narrow();
};

const remember = (collapsed: boolean): void => { try { localStorage.setItem(SIDEBAR_KEY, collapsed ? "1" : "0"); } catch { /* storage blocked */ } };

export const useUi = create<UiState>((set, get) => ({
  connection: "connecting",
  sidebarCollapsed: initialCollapsed(),
  selected: null,
  paletteOpen: false,
  stopped: false,
  setConnection: (connection) => set({ connection }),
  toggleSidebar: () => { const next = !get().sidebarCollapsed; remember(next); set({ sidebarCollapsed: next }); },
  setSidebar: (collapsed) => { remember(collapsed); set({ sidebarCollapsed: collapsed }); },
  select: (project, id) => { const current = get().selected; if (current === null || current.project !== project || current.id !== id) set({ selected: { project, id } }); },
  setPalette: (paletteOpen) => set({ paletteOpen }),
  setStopped: (stopped) => set({ stopped }),
}));
