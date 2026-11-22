import { useEffect, useRef } from "react";
import { overlayOpen, inEditable } from "@/lib/shell-keys";
import { useUi } from "@/store/ui";

/**
 * Enter on a view opens the task modal of the selected task, unless a link or button has focus (that control's
 * own action) or a dialog is open (the legacy page's rule, ported).
 */
export const useOpenSelectedKey = (project: string, open: (id: string) => void): void => {
  const ref = useRef(open);
  ref.current = open;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Enter" || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (overlayOpen() || inEditable(event)) return;
      if ((document.activeElement as Element | null)?.closest?.("a, button")) return;
      const selected = useUi.getState().selected;
      if (selected === null || selected.project !== project) return;
      event.preventDefault();
      ref.current(selected.id);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [project]);
};
