import { useEffect, useMemo, useRef, useState } from "react";
import { hostname } from "node:os";
import { isAbsolute, relative } from "node:path";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { commentSummary, commentsLine, evidenceKindOf, readPrRecord, reviewDoors, type IssueBlobAttachment } from "@tasks/domain";
import type { SessionRow } from "@tasks/surface";
import { artifactGroups, changesTree, minimapBars, threadLocation, type ArtifactRow, type ChangesRow, type MinimapBar } from "@tasks/review/taskview";
import { navWidth, useApp, type ReviewState } from "./context.js";
import type { RouteEntry } from "./routes.js";
import { TASKS_MIN_WIDTH, TASKS_WIDTH, TaskList } from "./tasklist.js";
import { DIFF_TAB_KEYS, DiffTab, liveCount, locationThreads, reviewEvidence, wrapKeyLine } from "./diff.js";
import { EvidenceImage } from "./evidence-image.js";
import { ThreadPane, type ThreadApi } from "./thread.js";
import { MAIN_TABS, bundleTasks, filteredTasks, nextToReview, reviewTally, stepTask, tallyLine, type MainTab } from "./review-filter.js";
import { commentStatusBadge } from "@tasks/review/lifecycle";
import { colors, priorityLabel, statusColor } from "../theme.js";
import { relativeAge, truncate } from "../format.js";

/**
 * The task view (`5`, `tk://task`) — spec VIEW 1. The center column leads
 * with the work: title, a meta line, the chips row (`worktree <path>`,
 * `<branch> → <base>`), the primary action `◧ v open diff`, the description,
 * then the main column's own tab row — `EVIDENCE │ DIFF │ COMMENTS`, opening
 * on Evidence (R83; `tab` cycles) — the verdict row (`A` approve → next, `X`
 * reject; R92) and the review doors.
 *   Evidence: one large image with a strip of the others (`h` / `l`), kind
 *     labels where set, `c` comments on the image at `evidence:<id>`; no
 *     evidence → `NO_EVIDENCE_LINE` in place of the image (R84, R87). The
 *     ARTIFACTS list (`J`/`K`, `o`) sits under it.
 *   Diff: the full diff in place — diff.tsx's `DiffTab`, the same workbench
 *     and keys as the full diff view (R72, R85). Its keys win on this tab.
 *   Comments: the task's one comment store, each comment with where it was
 *     made (R73, R86).
 * Sessions, changes, workspace and minimap live in a tabbed right rail — a
 * second tab row, never merged with the main one (R67; `shift+tab`, `j`/`k`,
 * `↵` opens the diff modal). There is no start-work key here. Below 100 columns the rail is hidden and the chips row
 * keeps only the worktree chip, so the worktree never drops out of sight.
 * From 130 columns a left TASKS column (tasklist.tsx) lists the working tasks;
 * a click or `[` / `]` retargets the view (App keys TaskView by the shown id,
 * so per-task state resets on a switch). With a review bundle set the column
 * carries the review filter (tasklist.tsx; `F` flips Review / All) and
 * `[` / `]` and approve walk the filtered list (R82, R92); below 130 columns
 * a one-line `REVIEW i/n · tallies` strip stands in for the hidden column.
 * `ensureReview` keeps the review session (and its 04-01 live watch) warm,
 * so CHANGES / MINIMAP / WORKSPC show the worktree's live state.
 */

export type RailTab = "sessions" | "changes" | "workspace" | "minimap";

export const RAIL_TABS: readonly { readonly tab: RailTab; readonly label: string }[] = [
  { tab: "sessions", label: "SESSIONS" },
  { tab: "changes", label: "CHANGES" },
  { tab: "workspace", label: "WORKSPC" },
  { tab: "minimap", label: "MINIMAP" },
];

/** The tab row text, `SESSIONS │ CHANGES │ WORKSPC │ MINIMAP`. */
export const RAIL_TAB_ROW = RAIL_TABS.map((entry) => entry.label).join(" │ ");

/** The main column's tab labels, in `tab` order (R83). */
export const MAIN_TAB_LABELS: Readonly<Record<MainTab, string>> = { evidence: "EVIDENCE", diff: "DIFF", comments: "COMMENTS", messages: "MESSAGES" };

/** R87: shown in place of the image when the task has no evidence. */
export const NO_EVIDENCE_LINE = "⚠ no evidence on this task";

/** Description rows the header keeps above the tabs (2 beside the in-place diff); the rest is counted, not drawn. */
const DESCRIPTION_ROWS = 4;

/** `before shot.png` — an evidence entry's strip label: its kind (when set), then its name. */
export const evidenceLabel = (entry: IssueBlobAttachment, nameWidth = 18): string => {
  const kind = evidenceKindOf(entry);
  return `${kind === null ? "" : `${kind} `}${truncate(entry.name, nameWidth)}`;
};

/**
 * The slice of the evidence strip that fits `room` cells around `current`:
 * grows outward from the current entry, right side first. Entries are joined
 * by ` │ ` (3 cells).
 */
export const stripWindow = (labels: readonly string[], current: number, room: number): { readonly start: number; readonly end: number } => {
  if (labels.length === 0) return { start: 0, end: 0 };
  const at = Math.max(0, Math.min(current, labels.length - 1));
  let start = at;
  let end = at + 1;
  let used = labels[at]!.length;
  for (;;) {
    const right = end < labels.length ? labels[end]!.length + 3 : null;
    const left = start > 0 ? labels[start - 1]!.length + 3 : null;
    if (right !== null && used + right <= room) { used += right; end += 1; continue; }
    if (left !== null && used + left <= room) { used += left; start -= 1; continue; }
    return { start, end };
  }
};

/** A stored comment body without its `[review <loc>]` storage tag (the row prints the location itself). */
const untagged = (body: string): string => body.replace(/^\[review [^\]]*\]\s*/, "");

/** CHANGES footer while the 04-01 live watch runs (`ReviewState.watching`). */
export const LIVE_LINE = "live from the worktree";

/** Below this terminal width the rail is hidden (D-03). */
export const NARROW_WIDTH = 100;
const RAIL_WIDTH = 42;
/** Rail content width: the rail minus its left border and padding. */
const RAIL_INNER = RAIL_WIDTH - 3;

/** `left … right` on one line of `width` cells, the right part flush right. */
const spread = (left: string, right: string, width: number): string => {
  const room = Math.max(1, width - right.length - 1);
  const head = truncate(left, room);
  return `${head}${" ".repeat(Math.max(1, width - head.length - right.length))}${right}`;
};

/** A rows window of `size` around `cursor`, so huge changesets never render every row (T-09-06). */
const windowed = <T,>(rows: readonly T[], cursor: number, size: number): { readonly start: number; readonly rows: readonly T[] } => {
  const start = Math.max(0, Math.min(cursor - size + 1, rows.length - size));
  const from = Math.max(0, Math.min(start, cursor));
  return { start: from, rows: rows.slice(from, from + size) };
};

const basename = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** Worktree path relative to the workspace root when under it, else absolute. */
const displayPath = (path: string, root: string): string => {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) ? rel : path;
};

const defaultTab = (review: ReviewState | null): RailTab => {
  const source = review?.source ?? null;
  if (source === null) return "sessions";
  // Changes first when there is something to show there: files, the
  // tk-work hint, or the source error.
  return source.files.length > 0 || source.empty !== null || source.error !== null ? "changes" : "sessions";
};

/** The spec's blue "needs review" dot. */
const REVIEW_DOT = colors.accent;

const sessionColor = (state: string): string => (state === "done" ? colors.green : state === "running" ? colors.yellow : colors.dim);

export const TaskView = () => {
  const { state, actions } = useApp();
  const { width: termWidth, height: termHeight } = useTerminalDimensions();
  const issue = state.board.issues.find((candidate) => candidate.id === state.detailId) ?? state.board.issues[0];
  const review = state.review !== null && state.review.issueId === issue?.id ? state.review : null;
  const source = review?.source ?? null;
  const [chosenTab, setChosenTab] = useState<RailTab | null>(null);
  const [cursors, setCursors] = useState<Record<RailTab, number>>({ sessions: 0, changes: 0, workspace: 0, minimap: 0 });
  const [sessions, setSessions] = useState<readonly SessionRow[] | null>(null);
  // ARTIFACTS cursor (`J`/`K`) and which list `o` opens from: the artifacts, or the rail's CHANGES row.
  const [artifactCursor, setArtifactCursor] = useState(0);
  const artifactCursorRef = useRef(0);
  artifactCursorRef.current = artifactCursor;
  const [focus, setFocus] = useState<"artifacts" | "rail" | null>(null);
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const tab = chosenTab ?? defaultTab(review);
  // Main-column tab (App state: the shell's key layer reads it too) and the Evidence tab's image cursor (`h` / `l`).
  const mainTab = state.taskTab;
  const mainTabRef = useRef(mainTab);
  mainTabRef.current = mainTab;
  const [imageCursor, setImageCursor] = useState(0);
  const imageCursorRef = useRef(0);
  imageCursorRef.current = imageCursor;
  const wide = termWidth >= NARROW_WIDTH;
  // Read live in the key handler: a key right after a resize must not see the old width.
  const wideRef = useRef(wide);
  wideRef.current = wide;
  const showTasks = termWidth >= TASKS_MIN_WIDTH;
  // Keys can arrive before useKeyboard re-binds after a state change (tab, then
  // j, then ↵ in one burst): the handler reads the live tab and cursors from
  // refs that it also updates synchronously.
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const cursorsRef = useRef(cursors);
  cursorsRef.current = cursors;
  // `[` `]` bursts: the second press can land before the keyed remount, so step from a ref.
  const shownRef = useRef<string | null>(null);
  if (shownRef.current === null) shownRef.current = issue?.id ?? null;

  // Keep the review session warm for this task so the rail shows live data.
  useEffect(() => {
    if (issue !== undefined) actions.ensureReview(issue.id);
  }, [issue?.id, actions.ensureReview]);

  // SESSIONS: re-read on the board poll (fetchedAt) so new runs show up.
  const fetchedAt = state.board.fetchedAt.getTime();
  useEffect(() => {
    if (issue === undefined) return;
    let alive = true;
    void state.store.surface.taskSessions(issue.id).then(
      (rows) => { if (alive) setSessions(rows); },
      () => { if (alive) setSessions([]); },
    );
    return () => { alive = false; };
  }, [issue?.id, fetchedAt, state.store.surface]);

  // MESSAGES: the task's agent messages (tab label counts), re-read with the board.
  const [messageCounts, setMessageCounts] = useState<{ readonly total: number; readonly open: number } | null>(null);
  useEffect(() => {
    if (issue === undefined) return;
    let alive = true;
    void state.store.surface.messageList(issue.id).then(
      (result) => { if (alive) setMessageCounts(result.ok ? result.value.counts : null); },
      () => { if (alive) setMessageCounts(null); },
    );
    return () => { alive = false; };
  }, [issue?.id, fetchedAt, state.store.surface]);
  const messageApi: ThreadApi | null = useMemo(() => {
    if (issue === undefined) return null;
    const { surface } = state.store;
    const id = issue.id;
    return {
      load: async () => {
        const result = await surface.messageList(id);
        if (!result.ok) throw new Error(result.error.message);
        return result.value.messages;
      },
      answer: async (params) => {
        const result = await surface.messageAnswer(params.id, params.thread, { answers: params.answers, note: params.note });
        if (!result.ok) throw new Error(result.error.message);
      },
    };
  }, [issue?.id, state.store]);

  const stats = source?.stats ?? [];
  const threads = review?.threads ?? [];
  const changes: readonly ChangesRow[] = changesTree(stats, threads);
  const bars: readonly MinimapBar[] = minimapBars(stats);
  const rowCount = (which: RailTab): number =>
    which === "changes" ? changes.length : which === "minimap" ? bars.length : which === "sessions" ? sessions?.length ?? 0 : 0;
  const cursorOf = (which: RailTab): number => Math.max(0, Math.min(cursorsRef.current[which], rowCount(which) - 1));
  const artifactRows: readonly ArtifactRow[] = issue === undefined ? [] : artifactGroups(issue.attachments, stats, threads).groups.flatMap((group) => group.rows);
  const artifactAt = Math.max(0, Math.min(artifactCursor, artifactRows.length - 1));
  // `o` opens from the list last moved in; before any move, the artifacts when there are any.
  const opensFrom = (): "artifacts" | "rail" => focusRef.current ?? (artifactRows.length > 0 ? "artifacts" : "rail");
  const setFocusNow = (next: "artifacts" | "rail"): void => { focusRef.current = next; setFocus(next); };
  const evidence = reviewEvidence(issue);
  const bundle = state.reviewFilter;
  const reviewing = bundle !== null && state.tasksFilter === "review";
  /** The rows `[` / `]` and approve walk: the TASKS column's filtered list (R82, R92). */
  const listFor = (shown: string) => filteredTasks(state.board.issues, bundle, state.tasksFilter, shown);
  const verdict = (status: "approved" | "rejected"): void => {
    const shown = shownRef.current;
    if (shown === null) return;
    // Decide where approve goes before the status moves under the list.
    const next = status === "approved" ? nextToReview(listFor(shown), shown, reviewing) : null;
    void actions.setVerdict(shown, status).then((ok) => {
      if (!ok || next === null || shownRef.current !== shown) return;
      shownRef.current = next;
      actions.openTask(next);
    });
  };

  useKeyboard((key) => {
    // The diff modal, composer and overlays own their keys.
    if (state.diffOpen || state.composer.mode !== "closed" || state.modalId !== null || state.paletteOpen || state.helpOpen) return;
    // The Diff tab's inline hunk edit buffer owns every key.
    if ((state.review?.edit ?? null) !== null) return;
    // The Messages tab's thread owns its keys (cards, Other / note / reply lines); only tab leaves it.
    if (mainTabRef.current === "messages" && (key.name !== "tab" || state.inputCaptured)) return;
    if (key.name === "tab") {
      if (!key.shift) {
        // R88: tab cycles the main column's tabs — Evidence → Diff → Comments.
        const next = MAIN_TABS[(MAIN_TABS.indexOf(mainTabRef.current) + 1) % MAIN_TABS.length]!;
        mainTabRef.current = next;
        actions.setTaskTab(next);
        return;
      }
      // shift+tab: the rail's own tab row (R67), forward.
      if (!wideRef.current) return;
      const at = RAIL_TABS.findIndex((entry) => entry.tab === tabRef.current);
      const next = RAIL_TABS[(at + 1) % RAIL_TABS.length]!.tab;
      tabRef.current = next;
      setChosenTab(next);
      setFocusNow("rail");
      return;
    }
    // Review filter and verdict: capitals, so they never collide with the diff's own keys on the Diff tab.
    if (key.sequence === "F") {
      if (bundle !== null) actions.setTasksFilter(state.tasksFilter === "review" ? "all" : "review");
      return;
    }
    if (key.sequence === "A") { verdict("approved"); return; }
    if (key.sequence === "X") { verdict("rejected"); return; }
    if (key.sequence === "V") { actions.openDiffModalAt(null, null); return; }
    // On the Diff tab the diff's own keys win (`[` / `]` hunks, `l` line numbers, `j`/`k`, `c`, `v`, `o`, `q`, …):
    // DiffTab binds them; only the rail's arrows and ↵ stay with the task view.
    const inDiff = mainTabRef.current === "diff";
    if (!inDiff && (key.sequence === "[" || key.sequence === "]")) {
      // R34 / R82: previous / next task of the filtered list, wrapping.
      const shown = shownRef.current;
      if (shown === null) return;
      const next = stepTask(listFor(shown), shown, key.sequence === "]" ? 1 : -1);
      if (next === null) return;
      shownRef.current = next;
      actions.openTask(next);
      return;
    }
    if (!inDiff && mainTabRef.current === "evidence" && (key.sequence === "h" || key.sequence === "l")) {
      // R88: previous / next evidence image, wrapping.
      if (evidence.length < 2) return;
      const at = Math.min(imageCursorRef.current, evidence.length - 1);
      const next = (at + (key.sequence === "l" ? 1 : evidence.length - 1)) % evidence.length;
      imageCursorRef.current = next;
      setImageCursor(next);
      return;
    }
    if (inDiff && !(key.name === "up" || key.name === "down" || key.name === "return" || key.name === "enter" || key.sequence === "C" || key.sequence === "P")) return;
    if (mainTabRef.current === "evidence" && (key.sequence === "J" || key.sequence === "K")) {
      const max = Math.max(0, artifactRows.length - 1);
      const next = Math.max(0, Math.min(max, Math.min(artifactCursorRef.current, max) + (key.sequence === "J" ? 1 : -1)));
      artifactCursorRef.current = next;
      setArtifactCursor(next);
      setFocusNow("artifacts");
      return;
    }
    if (key.sequence === "o") {
      // D-05: open the selected artifact (or the CHANGES file row) as a file.
      if (mainTabRef.current === "evidence" && opensFrom() === "artifacts") {
        const row = artifactRows[Math.max(0, Math.min(artifactCursorRef.current, artifactRows.length - 1))];
        if (row === undefined) return;
        if (row.kind === "evidence" && row.evidenceId !== null) actions.openArtifact({ kind: "evidence", id: row.evidenceId, name: row.name });
        else if (row.path !== null) actions.openArtifact({ kind: "file", path: row.path });
        return;
      }
      if (wideRef.current && tabRef.current === "changes") {
        const row = changes[cursorOf("changes")];
        if (row !== undefined && row.kind === "file") actions.openArtifact({ kind: "file", path: row.path });
      }
      return;
    }
    if (wideRef.current && (key.name === "j" || key.name === "down" || key.name === "k" || key.name === "up") && !(inDiff && (key.name === "j" || key.name === "k"))) {
      const delta = key.name === "j" || key.name === "down" ? 1 : -1;
      const active = tabRef.current;
      const max = Math.max(0, rowCount(active) - 1);
      const current = cursorsRef.current;
      const next = { ...current, [active]: Math.max(0, Math.min(max, Math.min(current[active], max) + delta)) };
      cursorsRef.current = next;
      setCursors(next);
      setFocusNow("rail");
      return;
    }
    if (wideRef.current && (key.name === "return" || key.name === "enter")) {
      if (tabRef.current === "changes") {
        const row = changes[cursorOf("changes")];
        // D-04: a file row opens the modal at that file; a dir row at the first file needing review.
        if (row !== undefined && row.kind === "file") actions.openDiffModalAt(row.path, null);
        else actions.openDiffModalAt(null, null);
      } else if (tabRef.current === "minimap") {
        const bar = bars[cursorOf("minimap")];
        if (bar !== undefined) actions.openDiffModalAt(bar.path, bar.hunkIndex);
      }
      return;
    }
    // 11-05 WORKSPC actions: C commit (composer) · P open pr — only on the WORKSPC tab.
    if (wideRef.current && tabRef.current === "workspace" && (key.sequence === "C" || key.sequence === "P")) {
      if (issue === undefined) return;
      if (key.sequence === "C") actions.openComposer("commit", issue.id);
      else void actions.openPr(issue.id);
      return;
    }
    if (inDiff) return;
    switch (key.sequence) {
      case "v": actions.setView("diff"); break;
      case "c": {
        if (issue === undefined) break;
        // R73 / R74 / R84: on the Evidence tab `c` comments on the image shown, at `evidence:<id>`.
        const entry = mainTabRef.current === "evidence" ? evidence[Math.min(imageCursorRef.current, evidence.length - 1)] : undefined;
        if (entry === undefined) actions.openComposer("comment", issue.id);
        else if (review === null) actions.notify("review loading — try again");
        else actions.openReviewComposer("comment", { filePath: `evidence:${entry.id}`, line: null, endLine: null, evidenceId: entry.id });
        break;
      }
      // The annotator on the task's description: select, then a / c / d notes that land as review comments.
      case "a": if (issue !== undefined) actions.openAnnotate({ issueId: issue.id, path: null }); break;
      case "q": actions.quit(); break;
      default: break;
    }
  });

  if (issue === undefined) return null;
  const doors = reviewDoors(issue.id, state.board.webBase, state.board.workspace);
  const root = state.store.surface.store.root;
  const centerWidth = Math.max(20, termWidth - navWidth(state) - (showTasks ? TASKS_WIDTH : 0) - (wide ? RAIL_WIDTH : 0) - 3);
  const recorded = typeof issue.metadata["worktree"] === "string" && issue.metadata["worktree"] !== "" ? issue.metadata["worktree"] : null;
  const worktreePath = recorded ?? source?.worktree ?? null;
  const worktreeChip = worktreePath === null ? `[ no worktree — tk work ${issue.id} ]` : `[ worktree ${displayPath(worktreePath, root)} ]`;
  const baseShort = (source?.base ?? null) === null ? "—" : source!.base!.slice(0, 7);
  const branchChip = issue.branch === null || issue.branch === "" ? null : `[ ${issue.branch} → ${baseShort} ]`;
  const branchInline = branchChip !== null && worktreeChip.length + 2 + branchChip.length <= centerWidth;
  const descriptionLines = issue.description === "" ? ["(no description)"] : issue.description.split("\n");
  const descriptionRows = mainTab === "diff" ? 2 : DESCRIPTION_ROWS;
  const description = descriptionLines.slice(0, descriptionRows);
  const descriptionMore = descriptionLines.length - description.length;
  const artifacts = artifactGroups(issue.attachments, stats, threads);
  const { counts } = artifacts;
  const panelRows = Math.max(3, termHeight - 10);
  const artifactsFocused = (focus ?? (artifactRows.length > 0 ? "artifacts" : "rail")) === "artifacts";
  // The one comment store (R73): review threads carry a location; plain task comments are `→ task`.
  const plainComments = issue.comments.filter((comment) => !/^\[review /.test(comment.text));
  const commentTotal = threads.length + plainComments.length;
  const imageAt = Math.max(0, Math.min(imageCursor, evidence.length - 1));
  const shownEvidence = evidence[imageAt];
  const tabCount: Readonly<Record<MainTab, string>> = {
    evidence: `${evidence.length}`,
    diff: source === null ? "…" : `${stats.length} file${stats.length === 1 ? "" : "s"}`,
    comments: `${commentTotal}`,
    messages: messageCounts === null ? "…" : messageCounts.open > 0 ? `${messageCounts.open} open` : `${messageCounts.total}`,
  };
  const tally = bundle === null ? null : reviewTally(state.board.issues, bundle);
  const bundleAt = bundle === null ? -1 : bundleTasks(state.board.issues, bundle).findIndex((candidate) => candidate.id === issue.id);
  const railHint = wide ? "  shift+tab rail tabs" : "";
  const keyHints = mainTab === "evidence"
    ? [`tab main tabs  h/l image  [ ] task  c comment on the image  J/K artifacts  o open${railHint}  q quit`]
    : mainTab === "diff"
      ? [DIFF_TAB_KEYS, `tab main tabs${railHint}  V diff modal  q quit`]
      : mainTab === "messages"
        ? [`tab main tabs  j/k choice  J/K card  space pick  o other  s skip  r recommended  n note  m reply  S send${railHint}  q quit`]
        : [`tab main tabs  [ ] task  c comment${railHint}  q quit`];
  const hintRows = keyHints.flatMap((line) => wrapKeyLine(line, centerWidth));
  // The large image's cell box (R84): the rows the terminal has left once the header, the tab row, the rows under
  // the image (caption, strip, its comments, the ARTIFACTS list) and the footer are drawn — never under 6.
  const headerRows = 6 + (wide && branchChip !== null && !branchInline ? 1 : 0) + 1 + description.length + (descriptionMore > 0 ? 1 : 0) + (!showTasks && bundle !== null ? 2 : 0) + 3;
  const imageThreads = shownEvidence === undefined ? 0 : Math.min(3, locationThreads(threads, `evidence:${shownEvidence.id}`).length);
  const underImage = 3 + imageThreads + 3 + artifacts.groups.length + artifactRows.length + (artifactRows.length > 0 ? 1 : 0);
  const imageBox = { width: Math.max(8, centerWidth - 4), height: Math.max(6, termHeight - headerRows - (3 + hintRows.length) - 1 - underImage) };

  const mainTabRow = (
    <box style={{ flexDirection: "column", flexShrink: 0, marginTop: 1 }}>
      <box style={{ flexDirection: "row", height: 1 }}>
        {MAIN_TABS.map((entry, index) => (
          <box key={entry} style={{ flexShrink: 0 }} onMouseDown={() => actions.setTaskTab(entry)}>
            <text fg={entry === mainTab ? colors.accent : colors.dim} content={`${index === 0 ? "" : " │ "}${MAIN_TAB_LABELS[entry]} · ${tabCount[entry]}`} />
          </box>
        ))}
        {centerWidth >= 60 ? <text fg={colors.border} content="   tab cycles" /> : null}
      </box>
      <text>
        {MAIN_TABS.map((entry, index) => (
          <span key={entry} fg={entry === mainTab ? colors.accent : colors.border}>
            {`${index === 0 ? "" : "───"}${(entry === mainTab ? "━" : "─").repeat(`${MAIN_TAB_LABELS[entry]} · ${tabCount[entry]}`.length)}`}
          </span>
        ))}
      </text>
    </box>
  );

  const evidencePanel = (() => {
    const labels = evidence.map((entry) => evidenceLabel(entry));
    const strip = stripWindow(labels, imageAt, Math.max(10, centerWidth - 18));
    const here = shownEvidence === undefined ? [] : locationThreads(threads, `evidence:${shownEvidence.id}`);
    const kind = shownEvidence === undefined ? null : evidenceKindOf(shownEvidence);
    return (
      <box style={{ flexDirection: "column" }}>
        {shownEvidence === undefined ? (
          <box style={{ flexDirection: "column" }}>
            <text fg={colors.yellow} content={truncate(NO_EVIDENCE_LINE, centerWidth)} />
            <text fg={colors.dim} content={truncate(`attach it: tk attach ${issue.id} --evidence <file> [--kind mock|before|after]`, centerWidth)} />
          </box>
        ) : (
          <box style={{ flexDirection: "column" }}>
            {/* Keyed per entry: an image never morphs into the next one in place. */}
            <EvidenceImage
              key={shownEvidence.id}
              issueId={issue.id}
              refId={shownEvidence.id}
              maxCellWidth={imageBox.width}
              box={imageBox}
              caption={{ comments: liveCount(threads, `evidence:${shownEvidence.id}`) }}
            />
            <text>
              {kind === null ? null : <span fg={colors.yellow}>{`  ${kind}`}</span>}
              <span fg={colors.dim}>{truncate(`  ${shownEvidence.mime} · c comment on this image`, Math.max(1, centerWidth - (kind === null ? 0 : kind.length + 2)))}</span>
            </text>
            <text>
              <span fg={colors.dim}>{`h ‹ ${strip.start > 0 ? "… " : ""}`}</span>
              {labels.slice(strip.start, strip.end).map((label, offset) => {
                const index = strip.start + offset;
                return (
                  <span key={evidence[index]!.id} fg={index === imageAt ? colors.accent : colors.dim} bg={index === imageAt ? colors.selection : colors.bg}>
                    {`${offset === 0 ? "" : " │ "}${label}`}
                  </span>
                );
              })}
              <span fg={colors.dim}>{`${strip.end < labels.length ? " …" : ""} › l  ${imageAt + 1} / ${evidence.length}`}</span>
            </text>
            {here.slice(0, 3).map((thread) => {
              const first = thread.comments[0];
              return (
                <text key={thread.id}>
                  <span fg={colors.cyan}>{`  ${first?.author ?? "?"}: `}</span>
                  <span fg={colors.text}>{truncate(untagged((first?.body ?? "").split("\n")[0] ?? ""), Math.max(8, centerWidth - (first?.author.length ?? 1) - 6))}</span>
                </text>
              );
            })}
          </box>
        )}

        <text fg={colors.dim} style={{ marginTop: 1 }} content={truncate("ARTIFACTS — evidence on the task", centerWidth)} />
        <text>
          <span fg={colors.dim}>{`${counts.src} src · `}</span>
          <span fg={colors.yellow}>{`${counts.edit} edit`}</span>
          <span fg={colors.dim}> · </span>
          <span fg={colors.green}>{`${counts.new} new`}</span>
          <span fg={colors.dim}>{` · ${counts.other} other`}</span>
        </text>
        {artifacts.groups.map((group) => (
          <box key={group.label} style={{ flexDirection: "column" }}>
            <text fg={colors.dim} content={`${group.label} (${group.rows.length})`} />
            {group.rows.map((row) => {
              const active = artifactsFocused && artifactRows[artifactAt]?.key === row.key;
              return (
                <text key={row.key}>
                  <span fg={active ? colors.accent : colors.text} bg={active ? colors.selection : colors.bg}>{truncate(`${active ? "▸" : " "} ${row.name}`, centerWidth - 6).padEnd(centerWidth - 6)}</span>
                  <span fg={row.comments > 0 ? REVIEW_DOT : colors.dim}>{row.comments > 0 ? `● ${row.comments}` : "—"}</span>
                </text>
              );
            })}
          </box>
        ))}
        {artifactRows.length > 0 ? <text fg={colors.dim} content={truncate("J/K select · o open", centerWidth)} /> : null}
      </box>
    );
  })();

  const commentsPanel = (
    <box style={{ flexDirection: "column" }}>
      <text>
        <span fg={colors.dim}>{`COMMENTS · ${commentTotal}`}</span>
        <span fg={colors.border}>{truncate(`   ${commentsLine(commentSummary(issue))}`, Math.max(0, centerWidth - 14))}</span>
      </text>
      {commentTotal === 0 ? <text fg={colors.dim} content={truncate("no comments yet — c adds one", centerWidth)} /> : null}
      {threads.map((thread) => {
        const where = `${threadLocation(thread)}${thread.line !== undefined ? `:${thread.line}` : ""}`;
        const badge = commentStatusBadge(thread.status);
        return (
          <box key={thread.id} style={{ flexDirection: "column" }}>
            {thread.comments.map((comment, index) => {
              const lead = index === 0 ? `${badge} ` : "  ↳ ";
              const tail = index === 0 ? ` → ${where}` : "";
              return (
                <text key={comment.id}>
                  <span fg={thread.status === "resolved" ? colors.green : colors.dim}>{lead}</span>
                  <span fg={colors.cyan}>{`${comment.author}: `}</span>
                  <span fg={colors.text}>{truncate(untagged(comment.body.split("\n")[0] ?? ""), Math.max(8, centerWidth - lead.length - comment.author.length - tail.length - 3))}</span>
                  <span fg={colors.dim}>{tail}</span>
                </text>
              );
            })}
          </box>
        );
      })}
      {plainComments.map((comment) => (
        <text key={comment.id}>
          <span fg={colors.cyan}>{`${comment.author}: `}</span>
          <span fg={colors.text}>{truncate(comment.text.split("\n")[0] ?? "", Math.max(8, centerWidth - comment.author.length - 10))}</span>
          <span fg={colors.dim}> → task</span>
        </text>
      ))}
    </box>
  );

  const tabRow = (
    <box style={{ flexDirection: "column", flexShrink: 0 }}>
      <text>
        {RAIL_TABS.map((entry, index) => (
          <span key={entry.tab} fg={entry.tab === tab ? colors.accent : colors.dim}>{`${index === 0 ? "" : " │ "}${entry.label}`}</span>
        ))}
      </text>
      <text>
        {RAIL_TABS.map((entry, index) => (
          <span key={entry.tab} fg={entry.tab === tab ? colors.accent : colors.border}>
            {`${index === 0 ? "" : "───"}${(entry.tab === tab ? "━" : "─").repeat(entry.label.length)}`}
          </span>
        ))}
      </text>
    </box>
  );

  const hint = (text: string) => <text fg={colors.dim} content={truncate(text, RAIL_INNER)} />;
  const sourceHint = source === null
    ? hint(review?.loading ?? true ? "resolving…" : "no review source")
    : source.error !== null
      ? <text fg={colors.red} content={truncate(source.error, RAIL_INNER)} />
      : source.empty === "no-branch"
        ? hint(`no branch yet — run tk work ${source.issueId}`)
        : null;

  const panel = (() => {
    if (tab === "sessions") {
      if (sessions === null) return hint("loading…");
      const cursor = cursorOf("sessions");
      const view = windowed(sessions, cursor, panelRows);
      return (
        <box style={{ flexDirection: "column" }}>
          <text fg={colors.dim} content="AGENT RUNS ON THE TASK" />
          <text fg={colors.dim} content={spread("STATUS  SESSION", "UPD", RAIL_INNER)} />
          {sessions.length === 0 ? hint("no agent sessions recorded") : view.rows.map((row, offset) => {
            const active = view.start + offset === cursor;
            const status = row.state.toUpperCase().padEnd(7);
            const age = relativeAge(new Date(row.updatedAt), state.board.fetchedAt);
            return (
              <text key={row.id}>
                <span fg={sessionColor(row.state)} bg={active ? colors.selection : colors.bg}>{status}</span>
                <span fg={colors.text} bg={active ? colors.selection : colors.bg}>{` ${spread(row.label, age, RAIL_INNER - status.length - 1)}`}</span>
              </text>
            );
          })}
          {hint("sessions live in the rail — the center column belongs to the work")}
        </box>
      );
    }
    if (tab === "changes") {
      if (sourceHint !== null) return sourceHint;
      if (changes.length === 0) return hint("no changes in the worktree");
      const cursor = cursorOf("changes");
      const view = windowed(changes, cursor, panelRows);
      return (
        <box style={{ flexDirection: "column" }}>
          {view.rows.map((row, offset) => {
            const active = view.start + offset === cursor;
            const label = `${"  ".repeat(row.depth)}${row.kind === "dir" ? `▸ ${row.name}` : `${row.name} [${row.status ?? "?"}]`}`;
            return (
              <text key={`${row.kind}:${row.path}`}>
                <span fg={active ? colors.accent : colors.text} bg={active ? colors.selection : colors.bg}>{truncate(label, RAIL_INNER - 2).padEnd(RAIL_INNER - 2)}</span>
                <span fg={REVIEW_DOT}>{row.needsReview ? " ●" : "  "}</span>
              </text>
            );
          })}
          {hint("↵ diff modal · shift+tab next")}
          {review?.watching === true ? (
            <text>
              <span fg={colors.dim}>{`${LIVE_LINE} `}</span>
              <span fg={colors.green}>●</span>
            </text>
          ) : null}
        </box>
      );
    }
    if (tab === "workspace") {
      if (source !== null && source.empty === "no-branch") return sourceHint;
      const dirty = source?.dirty ?? null;
      const pr = readPrRecord(issue.metadata);
      const line = (label: string, value: string, fg: string = colors.text) => (
        <text>
          <span fg={colors.dim}>{label.padEnd(9)}</span>
          <span fg={fg}>{truncate(value, RAIL_INNER - 9)}</span>
        </text>
      );
      return (
        <box style={{ flexDirection: "column" }}>
          {line("branch", `${issue.branch ?? "—"} → ${baseShort}`, colors.green)}
          {line("worktree", worktreePath === null ? "—" : displayPath(worktreePath, root))}
          {line("host", hostname())}
          {line("state", dirty === null ? "—" : dirty === 0 ? "clean" : `${dirty} dirty`, dirty !== null && dirty > 0 ? colors.yellow : colors.text)}
          {line("pr", pr === null ? "—" : `PR #${pr.number} · ${pr.state}`, pr === null ? colors.text : colors.accent)}
          {source !== null && source.error !== null ? <text fg={colors.red} content={truncate(source.error, RAIL_INNER)} /> : null}
          {hint("[C] commit  [P] open pr")}
        </box>
      );
    }
    if (sourceHint !== null) return sourceHint;
    if (bars.length === 0) return hint("no hunks to map");
    const cursor = cursorOf("minimap");
    const view = windowed(bars, cursor, panelRows);
    const labelWidth = Math.min(20, Math.max(...bars.map((bar) => `${basename(bar.path)}#${bar.hunkIndex + 1}`.length)));
    return (
      <box style={{ flexDirection: "column" }}>
        {view.rows.map((bar, offset) => {
          const active = view.start + offset === cursor;
          const label = truncate(`${basename(bar.path)}#${bar.hunkIndex + 1}`, labelWidth).padEnd(labelWidth);
          return (
            <text key={`${bar.path}#${bar.hunkIndex}`}>
              <span fg={active ? colors.accent : colors.text} bg={active ? colors.selection : colors.bg}>{label}</span>
              <span fg={bar.tone === "add" ? colors.green : colors.red}>{` ${"█".repeat(Math.max(1, Math.round(bar.size * 12)))}`}</span>
            </text>
          );
        })}
        {hint("↵ open in the diff modal")}
      </box>
    );
  })();

  return (
    <box style={{ flexGrow: 1, flexDirection: "row" }}>
      {/* left: the working tasks (R34), beside the VIEWS nav */}
      {showTasks ? <TaskList shownId={issue.id} height={termHeight} /> : null}
      {/* center: the work, front and center */}
      <box style={{ flexGrow: 1, flexDirection: "column", paddingLeft: 1, paddingTop: 1 }}>
        <box style={{ flexDirection: "column", flexShrink: 0 }}>
          <text fg={colors.text} content={truncate(issue.title, centerWidth)} />
          <text>
            <span fg={colors.dim}>{`${issue.id} · `}</span>
            <span fg={statusColor(issue.status)}>{issue.status}</span>
            <span fg={colors.dim}>{` · @${issue.assignee ?? "unassigned"} · ${priorityLabel(issue.priority)}`}</span>
          </text>
          <text>
            <span fg={worktreePath === null ? colors.dim : colors.cyan}>{truncate(worktreeChip, centerWidth)}</span>
            {wide && branchChip !== null && branchInline ? <span fg={colors.green}>{`  ${branchChip}`}</span> : null}
          </text>
          {/* The branch chip wraps under the worktree chip when both don't fit (e.g. beside the TASKS column). */}
          {wide && branchChip !== null && !branchInline ? <text fg={colors.green} content={truncate(branchChip, centerWidth)} /> : null}
          <text style={{ marginTop: 1 }}>
            <span fg={colors.accent}>◧ v open diff</span>
            <span fg={colors.dim}> · V diff modal · c comment</span>
          </text>
          <box style={{ flexDirection: "column", marginTop: 1 }}>
            {description.map((line, index) => (
              <text key={index} fg={issue.description === "" ? colors.dim : colors.text} content={truncate(line, centerWidth)} />
            ))}
            {descriptionMore > 0 ? <text fg={colors.dim} content={`… +${descriptionMore} more line${descriptionMore === 1 ? "" : "s"}`} /> : null}
          </box>
          {/* Below 130 columns the TASKS column is hidden: the review filter keeps one line here. */}
          {!showTasks && bundle !== null && tally !== null ? (
            <text style={{ marginTop: 1 }}>
              <span fg={colors.accent}>{reviewing ? `REVIEW ${bundleAt < 0 ? "–" : bundleAt + 1}/${tally.total}` : `ALL · bundle of ${tally.total}`}</span>
              <span fg={colors.dim}>{truncate(` · ${tallyLine(tally)} · [ ] task · F ${reviewing ? "all" : "review"}`, Math.max(1, centerWidth - 16))}</span>
            </text>
          ) : null}
          {mainTabRow}
        </box>
        {/* keyed per tab: the panel swaps whole, never morphs in place */}
        {mainTab === "diff" ? (
          <box key="diff" style={{ flexGrow: 1, flexDirection: "column" }}>
            <DiffTab width={centerWidth} keys={!state.diffOpen && state.modalId === null && !state.paletteOpen && !state.helpOpen} />
          </box>
        ) : mainTab === "messages" && messageApi !== null ? (
          <box key="messages" style={{ flexGrow: 1, flexDirection: "column" }}>
            <ThreadPane
              key={issue.id}
              task={issue.id}
              draftKey={`${state.store.surface.store.root}:${issue.id}`}
              api={messageApi}
              reloadKey={fetchedAt}
              width={centerWidth}
              height={Math.max(8, termHeight - headerRows - (3 + hintRows.length) - 4)}
            />
          </box>
        ) : (
          <scrollbox key={mainTab} style={{ flexGrow: 1 }} stickyScroll={false}>
            {mainTab === "evidence" ? evidencePanel : commentsPanel}
          </scrollbox>
        )}
        <box style={{ flexDirection: "column", flexShrink: 0 }}>
          {/* verdict — per task; approve advances the filtered list (R78, R92) */}
          <text>
            <span fg={colors.green}>A ✓ approve → next</span>
            <span fg={colors.dim}> · </span>
            <span fg={colors.red}>X ✕ reject</span>
            {bundle !== null && showTasks ? <span fg={colors.dim}> · F filter</span> : null}
          </text>
          {hintRows.map((row, index) => (
            <text key={`${index}:${row}`} fg={colors.dim} content={row} />
          ))}
          <text fg={colors.dim} content={truncate(`review  TUI ${doors.tui}`, centerWidth)} />
          <text fg={colors.dim} content={truncate(`        web ${doors.web}`, centerWidth)} />
        </box>
      </box>

      {/* right: tabbed rail */}
      {wide ? (
        <box style={{ width: RAIL_WIDTH, flexShrink: 0, flexDirection: "column", paddingLeft: 1, }} border={["left"]} borderStyle="single" borderColor={colors.border}>
          {tabRow}
          {/* keyed per tab: a content-<text> never morphs into a span-<text> in place */}
          <box key={tab} style={{ flexDirection: "column", marginTop: 1, flexGrow: 1 }}>{panel}</box>
        </box>
      ) : null}
    </box>
  );
};

/** Deep link `tk://task` — the task→review page (per-issue records are `tk://task/<id>`). */
export const taskViewRoute: RouteEntry = { kind: "task", path: ["task"], apply: (sink) => { sink.setView("task"); } };
