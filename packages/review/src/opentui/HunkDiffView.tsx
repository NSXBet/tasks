import { useCallback, useEffect, useRef, useState } from "react";
import type { ScrollBoxRenderable } from "@opentui/core";
import { HunkDiffBody } from "./HunkDiffBody";
import type { HunkDiffViewProps } from "./types";

/** Render one diff file body with an optional OpenTUI scrollbox wrapper. */
export function HunkDiffView({ diff, scrollable = true, onCursorRow, ...props }: HunkDiffViewProps) {
  const scroll = useRef<ScrollBoxRenderable | null>(null);
  const [cursorRow, setCursorRow] = useState<number | null>(null);
  // The line cursor stays on screen: the scrollbox moves only as far as it must.
  useEffect(() => {
    const box = scroll.current;
    if (box === null || cursorRow === null) return;
    const height = Math.max(1, box.viewport.height);
    if (cursorRow < box.scrollTop) box.scrollTop = cursorRow;
    else if (cursorRow >= box.scrollTop + height) box.scrollTop = cursorRow - height + 1;
  }, [cursorRow]);
  const track = useCallback((row: number | null) => {
    setCursorRow(row);
    onCursorRow?.(row);
  }, [onCursorRow]);
  const content = <HunkDiffBody file={diff} {...props} onCursorRow={track} />;

  if (!scrollable) {
    return content;
  }

  return (
    <scrollbox ref={scroll} width="100%" height="100%" scrollY={true} viewportCulling={true} focused={false}>
      {content}
    </scrollbox>
  );
}
