import { useEffect, useMemo, useRef } from "react";
import type { BoxRenderable, MouseEvent as TuiMouseEvent } from "@opentui/core";
import { DEFAULT_HUNK_GAP } from "../core/run/reviewGap";
import { DEFAULT_TAB_WIDTH } from "../core/run/tabWidth";
import { findMaxLineNumber } from "../ui/diff/codeColumns";
import { buildSplitRows, buildUnifiedRows } from "../ui/diff/diffRows";
import { DiffRowView } from "../ui/diff/DiffRowView";
import { FULL_CODE_CELL_COL_RANGE } from "../ui/diff/CodeCellView";
import type { CursorHighlight } from "../ui/diff/cursorHighlight";
import { diffMessage, fitText } from "../ui/diff/plannedRowText";
import { buildReviewRenderPlan } from "../ui/diff/reviewRenderPlan";
import { plannedReviewRowHeight, plannedReviewRowVisible } from "../ui/diff/reviewRowGeometry";
import { useHighlightedDiff } from "../ui/diff/useHighlightedDiff";
import { reviewRowId } from "../ui/lib/ids";
import { resolveTheme } from "../ui/themes";
import { normalizeHunkDiffLayout } from "./layout";
import { toInternalDiffFile } from "./model";
import { rowCarries, rowInRange, rowLineAt } from "./lineSelect";
import type { HunkDiffBodyProps } from "./types";

/** Render one diff file body without owning navigation, app chrome, or global shortcuts. */
export function HunkDiffBody({
  file,
  layout = "split",
  canonicalLayout,
  width,
  theme = "github-dark-default",
  showLineNumbers = true,
  showHunkHeaders = true,
  tabWidth = DEFAULT_TAB_WIDTH,
  hunkGap = DEFAULT_HUNK_GAP,
  wrapLines = false,
  horizontalOffset = 0,
  highlight = true,
  selectedHunkIndex = 0,
  lineCursor = null,
  lineSelection = null,
  onLineMouse,
  onCursorRow,
}: HunkDiffBodyProps) {
  const resolvedLayout = canonicalLayout ?? normalizeHunkDiffLayout(layout);
  const resolvedTheme = resolveTheme(theme, null);
  const internalFile = useMemo(() => (file ? toInternalDiffFile(file) : undefined), [file]);
  const resolvedHighlighted = useHighlightedDiff({
    file: internalFile,
    theme: resolvedTheme,
    shouldLoadHighlight: highlight,
  });
  const rows = useMemo(
    () =>
      internalFile
        ? resolvedLayout === "split"
          ? buildSplitRows(internalFile, resolvedHighlighted, resolvedTheme, tabWidth)
          : buildUnifiedRows(internalFile, resolvedHighlighted, resolvedTheme, tabWidth)
        : [],
    [internalFile, resolvedHighlighted, resolvedLayout, resolvedTheme, tabWidth],
  );
  const plannedRows = useMemo(
    () =>
      internalFile
        ? buildReviewRenderPlan({
            fileId: internalFile.id,
            rows,
            showHunkHeaders,
            hunkGap,
          })
        : [],
    [hunkGap, internalFile, rows, showHunkHeaders],
  );
  const lineNumberDigits = useMemo(
    () => String(internalFile ? findMaxLineNumber(internalFile) : 1).length,
    [internalFile],
  );

  const bodyBox = useRef<BoxRenderable | null>(null);
  // Row geometry for the pointer and the scroll: where each visible planned row starts.
  const geometry = useMemo(() => {
    let top = 0;
    const entries: { readonly top: number; readonly height: number; readonly index: number }[] = [];
    plannedRows.forEach((plannedRow, index) => {
      const height = plannedReviewRowHeight(plannedRow, { layout: resolvedLayout, showHunkHeaders, width });
      if (height > 0) entries.push({ top, height, index });
      top += height;
    });
    return entries;
  }, [plannedRows, resolvedLayout, showHunkHeaders, width]);
  const cursorRowTop = useMemo(() => {
    if (lineCursor === null) return null;
    const hit = geometry.find((entry) => {
      const planned = plannedRows[entry.index];
      return planned?.kind === "diff-row" && rowCarries(planned.row, lineCursor.side, lineCursor.line);
    });
    return hit?.top ?? null;
  }, [geometry, lineCursor, plannedRows]);
  useEffect(() => { onCursorRow?.(cursorRowTop); }, [cursorRowTop, onCursorRow]);

  const pointer = (phase: "down" | "drag" | "up") => (event: TuiMouseEvent): void => {
    const box = bodyBox.current;
    if (box === null || onLineMouse === undefined) return;
    const offset = event.y - box.y;
    const hit = geometry.find((entry) => offset >= entry.top && offset < entry.top + entry.height);
    const planned = hit === undefined ? undefined : plannedRows[hit.index];
    if (planned?.kind !== "diff-row") return;
    const at = rowLineAt(planned.row, event.x - box.x, width);
    if (at !== null) onLineMouse({ phase, ...at });
  };

  /** Cursor and selection paint of one row. */
  const paintOf = (plannedRow: Extract<(typeof plannedRows)[number], { kind: "diff-row" }>): {
    cursorHighlight?: CursorHighlight;
    copySelectedRowRange?: typeof FULL_CODE_CELL_COL_RANGE;
    copySelectedSide?: "left" | "right";
  } => {
    const row = plannedRow.row;
    const cursor: CursorHighlight | undefined = lineCursor !== null && rowCarries(row, lineCursor.side, lineCursor.line)
      ? { stableKey: plannedRow.stableKey, style: "row", side: lineCursor.side }
      : undefined;
    const selected = lineSelection !== null && rowInRange(row, lineSelection);
    return {
      ...(cursor === undefined ? {} : { cursorHighlight: cursor }),
      ...(selected ? { copySelectedRowRange: FULL_CODE_CELL_COL_RANGE, copySelectedSide: lineSelection.side === "old" ? "left" as const : "right" as const } : {}),
    };
  };

  if (!internalFile) {
    return (
      <box style={{ width: "100%", paddingLeft: 1, paddingRight: 1 }}>
        <text fg={resolvedTheme.muted}>{fitText("No file selected.", Math.max(1, width - 2))}</text>
      </box>
    );
  }

  if (internalFile.metadata.hunks.length === 0) {
    return (
      <box style={{ width: "100%", paddingLeft: 1, paddingRight: 1, paddingBottom: 1 }}>
        <text fg={resolvedTheme.muted}>
          {fitText(diffMessage(internalFile), Math.max(1, width - 2))}
        </text>
      </box>
    );
  }

  return (
    <box
      ref={bodyBox}
      style={{ width: "100%", flexDirection: "column" }}
      {...(onLineMouse === undefined ? {} : { onMouseDown: pointer("down"), onMouseDrag: pointer("drag"), onMouseUp: pointer("up"), onMouseDragEnd: pointer("up") })}
    >
      {plannedRows.map((plannedRow) => {
        if (
          !plannedReviewRowVisible(plannedRow, {
            layout: resolvedLayout,
            showHunkHeaders,
            width,
          })
        ) {
          return null;
        }

        if (plannedRow.kind === "hunk-gap") {
          return (
            <box
              key={plannedRow.key}
              id={reviewRowId(plannedRow.key)}
              style={{
                width: "100%",
                height: plannedRow.height,
                backgroundColor: resolvedTheme.panel,
              }}
            />
          );
        }

        if (plannedRow.kind !== "diff-row") {
          return null;
        }

        return (
          <box
            key={plannedRow.key}
            id={reviewRowId(plannedRow.key)}
            style={{ width: "100%", flexDirection: "column" }}
          >
            <DiffRowView
              plannedRow={plannedRow}
              width={width}
              lineNumberDigits={lineNumberDigits}
              showLineNumbers={showLineNumbers}
              showHunkHeaders={showHunkHeaders}
              wrapLines={wrapLines}
              codeHorizontalOffset={horizontalOffset}
              theme={resolvedTheme}
              selected={plannedRow.row.hunkIndex === selectedHunkIndex}
              {...paintOf(plannedRow)}
            />
          </box>
        );
      })}
    </box>
  );
}
