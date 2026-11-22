import { useEffect, useRef } from "react";

/** The page-level handlers the keys call; read through a ref so the listener is installed once. */
export interface TaskKeyActions {
  readonly tab: "evidence" | "diff" | "comments";
  readonly cycleTab: () => void;
  /** `[` / `]`: another task of the shown list (no-op when there is nowhere to go). */
  readonly step: (delta: 1 | -1) => void;
  /** `h` / `l`: another evidence image, wrapping. */
  readonly stepEvidence: (delta: 1 | -1) => void;
  /** Enter outside a control: the task modal over this task (inventory 2.4 keys). */
  readonly openModal: () => void;
}

const FIELDS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/**
 * Task view keys (2.4 "keys"): `t` cycles the main tabs; `[` / `]` step the
 * TASKS column's list (not on the Diff tab, where the diff owns them); `h` / `l`
 * step evidence images (Evidence tab only); Esc blurs a focused field. Nothing
 * fires while typing in a field or with a modifier held. Enter on a focused
 * control is that control's own action (the browser's default; nothing here).
 * `composedPath()[0]` is the real target, so keys typed inside a shadow root
 * (the diff) are recognised as field input too.
 */
export const useTaskKeys = (actions: TaskKeyActions): void => {
  const ref = useRef(actions);
  ref.current = actions;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = (event.composedPath()[0] ?? event.target) as Element | null;
      const inField = target !== null && (FIELDS.has(target.tagName) || (target as HTMLElement).isContentEditable === true);
      if (event.key === "Escape") {
        if (inField) (target as HTMLElement).blur();
        return;
      }
      if (inField || event.metaKey || event.ctrlKey || event.altKey) return;
      const current = ref.current;
      // Enter on a focused link or button is that control's own action; anywhere else it opens the task modal.
      if (event.key === "Enter") {
        if (document.querySelector('[role="dialog"]') === null && !(document.activeElement as Element | null)?.closest?.("a, button")) { event.preventDefault(); current.openModal(); }
        return;
      }
      if (event.key === "t") { event.preventDefault(); current.cycleTab(); return; }
      if (current.tab === "diff" && ["[", "]", "h", "l"].includes(event.key)) return;
      if (event.key === "[" || event.key === "]") { event.preventDefault(); current.step(event.key === "]" ? 1 : -1); return; }
      if ((event.key === "h" || event.key === "l") && current.tab === "evidence") { event.preventDefault(); current.stepEvidence(event.key === "l" ? 1 : -1); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
};
