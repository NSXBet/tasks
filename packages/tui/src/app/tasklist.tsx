import type { Issue } from "@tasks/domain";
import { useApp } from "./context.js";
import { bundleTasks, filteredTasks, lacksEvidence, reviewTally, verdictMark, workingTasks, type TasksFilter } from "./review-filter.js";
import { colors, statusColor } from "../theme.js";
import { truncate } from "../format.js";

/**
 * The task view's left `TASKS` column (spec VIEW 1, R34): the working tasks,
 * one `●` status dot + title per row, the shown task highlighted with the
 * NavRail's `▎` band. A click or `[` / `]` (task.tsx) retargets the task view
 * through `actions.openTask`. It sits between the VIEWS NavRail and the
 * center column (R47 additive) and is hidden below `TASKS_MIN_WIDTH`.
 *
 * With a review bundle set (`tk review a b c`, `AppState.reviewFilter`) the
 * column carries the review filter (R79–R82): a `Review N │ All M` row (`F`
 * or a click flips it), on Review by default. Review lists only the bundle's
 * tasks in the bundle's order under a `✓ a · ✗ r · n left` tallies line; All
 * lists every working task with the bundle's marked `◆`. A bundle task shows
 * its verdict (`✓` / `✗`) and `⚠` when it has no evidence (R87). Without a
 * bundle the column is the plain working-tasks list.
 */

export const TASKS_WIDTH = 24;
/** Below this terminal width the TASKS column is hidden. */
export const TASKS_MIN_WIDTH = 130;

export { workingTasks } from "./review-filter.js";

/** The filter row with a bundle set: `▸Review 3 │ All 7`, the active side in accent behind a `▸` (R79, R81). */
export const filterLabels = (bundleCount: number, workingCount: number): { readonly review: string; readonly all: string } =>
  ({ review: `Review ${bundleCount}`, all: `All ${workingCount}` });

/**
 * The marks after a row's title: `◆` in the bundle (only under `all` — under
 * `review` every row is), `✓` approved / `✗` rejected, `⚠` no evidence (R87).
 * Tasks outside the bundle carry none.
 */
export const rowMarks = (issue: Issue, bundle: readonly string[] | null, filter: TasksFilter): string => {
  if (bundle === null || !bundle.includes(issue.id)) return "";
  return [filter === "all" ? "◆" : null, verdictMark(issue.status), lacksEvidence(issue) ? "⚠" : null].filter((mark) => mark !== null).join(" ");
};

/** A window of at most `size` rows that keeps `cursor` in view, roughly centered (T-09-25). */
const windowAround = <T,>(rows: readonly T[], cursor: number, size: number): { readonly start: number; readonly rows: readonly T[] } => {
  const room = Math.max(1, size);
  const start = Math.max(0, Math.min(cursor - Math.floor(room / 2), rows.length - room));
  return { start, rows: rows.slice(start, start + room) };
};

export const TaskList = ({ shownId, height }: { readonly shownId: string; readonly height: number }) => {
  const { state, actions } = useApp();
  const bundle = state.reviewFilter;
  const filter = state.tasksFilter;
  const tasks = filteredTasks(state.board.issues, bundle, filter, shownId);
  const at = Math.max(0, tasks.findIndex((issue) => issue.id === shownId));
  const reviewing = bundle !== null && filter === "review";
  // Top padding, header, footer hint, status bar and composer slack — plus the filter row and the tallies line.
  const view = windowAround(tasks, at, height - 6 - (bundle === null ? 0 : 1) - (reviewing ? 1 : 0));
  const inner = TASKS_WIDTH - 2;
  const labels = bundle === null ? null : filterLabels(bundleTasks(state.board.issues, bundle).length, workingTasks(state.board.issues, null).length);
  const tally = bundle === null ? null : reviewTally(state.board.issues, bundle);

  return (
    <box style={{ width: TASKS_WIDTH, flexShrink: 0, flexDirection: "column", paddingTop: 1 }} border={["right"]} borderStyle="single" borderColor={colors.border}>
      <text fg={colors.dim} content="TASKS" />
      {labels === null ? null : (
        <box style={{ flexDirection: "row", height: 1, flexShrink: 0 }}>
          <box onMouseDown={() => actions.setTasksFilter("review")}><text fg={reviewing ? colors.accent : colors.dim} content={`${reviewing ? "▸" : " "}${labels.review}`} /></box>
          <text fg={colors.border} content=" │" />
          <box onMouseDown={() => actions.setTasksFilter("all")}><text fg={reviewing ? colors.dim : colors.accent} content={`${reviewing ? " " : "▸"}${labels.all}`} /></box>
        </box>
      )}
      {reviewing && tally !== null ? (
        <text>
          <span fg={colors.green}>{`✓ ${tally.approved}`}</span>
          <span fg={colors.dim}> · </span>
          <span fg={colors.red}>{`✗ ${tally.rejected}`}</span>
          <span fg={colors.dim}> · </span>
          <span fg={colors.text}>{`${tally.left} left`}</span>
        </text>
      ) : null}
      {view.rows.map((issue) => {
        const active = issue.id === shownId;
        const marks = rowMarks(issue, bundle, filter);
        // band + dot + space, then the title, then ` marks` flush right.
        const titleWidth = Math.max(4, inner - 3 - (marks === "" ? 0 : marks.length + 1));
        const title = marks === "" ? truncate(issue.title, titleWidth) : truncate(issue.title, titleWidth).padEnd(titleWidth);
        return (
          <box
            key={issue.id}
            onMouseDown={() => actions.openTask(issue.id)}
            style={{ flexDirection: "row", ...(active ? { backgroundColor: colors.selection } : {}) }}
          >
            <text>
              <span fg={active ? colors.band : colors.dim}>{active ? "▎" : " "}</span>
              <span fg={statusColor(issue.status)}>{"● "}</span>
              {active
                ? <span fg={colors.text}><strong>{title}</strong></span>
                : <span fg={colors.dim}>{title}</span>}
              {marks === "" ? null : marks.split(" ").map((mark) => (
                <span key={mark} fg={mark === "✓" ? colors.green : mark === "✗" ? colors.red : mark === "⚠" ? colors.yellow : colors.accent}>{` ${mark}`}</span>
              ))}
            </text>
          </box>
        );
      })}
      <box style={{ flexGrow: 1 }} />
      <text fg={colors.dim} content={bundle === null ? "[ ] switch task" : "[ ] task · F filter"} />
    </box>
  );
};
