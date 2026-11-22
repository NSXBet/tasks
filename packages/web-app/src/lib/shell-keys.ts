import { useEffect, useRef } from "react";

const FIELDS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/** True when the keyboard event came from a text field or a contenteditable (`composedPath()[0]` sees into shadow roots). */
export const inEditable = (event: Event): boolean => {
  const target = (event.composedPath()[0] ?? event.target) as HTMLElement | null;
  return target !== null && target !== undefined && (FIELDS.has(target.tagName) || target.isContentEditable === true);
};

/** Any modal (diff modal, image viewer, palette, task modal) is a Radix dialog: the page's keys step aside for it. */
export const overlayOpen = (): boolean => document.querySelector('[role="dialog"]') !== null;

export interface ShellKeyActions {
  readonly palette: () => void;
  readonly sidebar: () => void;
  /** `1`..`4`: list, board, graph, insights; `5`: review; `6`: inbox. */
  readonly view: (digit: number) => void;
  /** `n`: the new-issue dialog. */
  readonly newIssue?: () => void;
  /** `/`: focus the search box. */
  readonly search?: () => void;
}

/**
 * Shell keys (inventory 2.1 items 1-3): `\` and Ctrl/Cmd+B toggle the sidebar, `:` and Ctrl/Cmd+K open the
 * palette, `1`..`4` the list/board/graph/insights views, `5` Review, `6` Inbox, `n` a new issue, `/` the search box.
 * Nothing fires while typing in a field, with another modifier held, or while a dialog is open.
 */
export const useShellKeys = (actions: ShellKeyActions): void => {
  const ref = useRef(actions);
  ref.current = actions;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return;
      if (overlayOpen() || inEditable(event)) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.altKey && event.key === "k") { event.preventDefault(); ref.current.palette(); return; }
      if (mod && !event.altKey && event.key === "b") { event.preventDefault(); ref.current.sidebar(); return; }
      if (mod || event.altKey) return;
      if (event.key === ":") { event.preventDefault(); ref.current.palette(); return; }
      if (event.key === "\\") { event.preventDefault(); ref.current.sidebar(); return; }
      if (event.key === "n" && ref.current.newIssue !== undefined) { event.preventDefault(); ref.current.newIssue(); return; }
      if (event.key === "/" && ref.current.search !== undefined) { event.preventDefault(); ref.current.search(); return; }
      if (/^[1-6]$/.test(event.key)) ref.current.view(Number(event.key));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
};
