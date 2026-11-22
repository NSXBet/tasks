import { createContext, useContext } from "react";
import type { UpdatePatch } from "@tasks/surface";
import type { HunkDiffFile, HunkDiffThemeName } from "@tasks/review/opentui";
import type { CreateThreadInput, ReviewThread } from "@tasks/review";
import type { Board, FilterKind, ImageSize, TuiStore } from "../store.js";
import type { ReviewSource } from "../review/source.js";
import type { DiffNoteInput, ReviewCursor } from "../review/lines.js";
import type { WatchEvent } from "@tasks/surface";
import type { MainTab, TasksFilter } from "./review-filter.js";
import type { InboxViewState } from "./inbox.js";
import type { GateDecision, GateOutcome } from "@tasks/review/annotate";

export type ViewKind = "list" | "board" | "graph" | "insights" | "inbox" | "task" | "artifact" | "diff" | "annotate";

/** The nav rail's column width when shown (nav.tsx). */
export const NAV_RAIL_WIDTH = 18;
/** Columns the shell's nav rail takes beside a view: 0 once `\` hides it. */
export const navWidth = (state: Pick<AppState, "navHidden">): number => (state.navHidden ? 0 : NAV_RAIL_WIDTH);

export type ComposerMode =
  | "closed"
  | "create"
  | "comment"
  | "title"
  | "description"
  | "assignee"
  | "labels"
  | "dep-add"
  | "dep-remove"
  | "confirm"
  | "search"
  | "review-comment"
  | "review-reply"
  | "review-edit"
  | "review-search"
  | "commit";

/** A destructive edit waiting on y/n. Rendered verbatim as `label — y/n`. */
export interface ConfirmRequest {
  readonly kind: "close" | "dep-remove";
  readonly id: string;
  readonly target: string | null;
  readonly label: string;
}

/** Where a review composer writes: thread placement, reply target, or the comment being edited. */
export interface ReviewComposerContext {
  readonly filePath: string | null;
  readonly line: number | null;
  /** Last line of a `line..endLine` range (a doc block); null for a single line or no line. */
  readonly endLine: number | null;
  readonly threadId: string | null;
  readonly commentId: string | null;
  /** Set when the comment targets an evidence entry: placement `evidence:<id>`, line null. */
  readonly evidenceId: string | null;
  /** A note on diff lines, a file or the whole change: the thread it creates (anchor, side) minus the body the composer types. */
  readonly note?: Omit<DiffNoteInput, "body">;
}

export interface ComposerState {
  readonly mode: ComposerMode;
  readonly forId: string | null;
  /** Prefill for edit modes (current title, current assignee, current search). */
  readonly initial: string;
  readonly confirm: ConfirmRequest | null;
  /** Placement for the review composer modes; null everywhere else. */
  readonly review: ReviewComposerContext | null;
}

/** What the artifact view (`6`, `tk://artifact`) shows: a file by repo-relative path, or one evidence blob. */
export type ArtifactTarget =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "evidence"; readonly id: string; readonly name: string };

/** What the annotator (`tk://annotate/<id>[?file=]`) shows: a task's description (path null) or a markdown file in its worktree. */
export interface AnnotateTarget {
  /** The task the notes land on; "" while a last-reply target has none yet. */
  readonly issueId: string;
  readonly path: string | null;
  /** A captured terminal pane (`tk-tui annotate --terminal`): `path` is its `tk:terminal:<ref>:<timestamp>` placement, `text` the capture. */
  readonly terminal?: { readonly name: string; readonly text: string };
  /** The agent's last reply (`tk://annotate/<id|_>?last=<session|->`): session null = pick from the project's newest sessions. */
  readonly reply?: { readonly session: string | null };
}

/**
 * The annotator's approval gate (`tk annotate --gate`): the session the
 * decision is delivered to, and who hears how the review ended.
 */
export interface GateSession {
  /** Approve (`A`) is offered; false = `--session` alone (notes reach the agent, nothing ends the review). */
  readonly gate: boolean;
  readonly session: string | null;
  /** The review ended: the outcome plus what the plain text names (`File: …`) and the reviewed target. */
  readonly onDecision: (outcome: GateOutcome, about: { readonly context: string; readonly target: string }) => void;
}

/** A new note for `review.thread.create`: placement, body and the quote anchor. */
export type NoteInput = Omit<CreateThreadInput, "author">;

/** An explicit review-composer placement (the artifact view's line, block, file and evidence comments). */
export interface ReviewPlacement {
  readonly filePath: string;
  readonly line: number | null;
  readonly endLine: number | null;
  readonly evidenceId: string | null;
}

/** Live review session: the resolved diff source plus thread state for one issue. */
export interface ReviewState {
  readonly issueId: string;
  readonly source: ReviewSource | null;
  readonly threads: readonly ReviewThread[];
  readonly layout: "unified" | "split";
  readonly fileIndex: number;
  readonly hunkIndex: number | null;
  /** Selected thread row within the active file's threads. */
  readonly threadIndex: number;
  readonly loading: boolean;
  /** Open in-view hunk edit buffer (D-03); null when closed. */
  readonly edit: ReviewEditState | null;
  /** True while a live watch controller runs for this source (drives the `watching worktree` line). */
  readonly watching: boolean;
  /** `s`: the full-page file nav is shown. */
  readonly showFiles: boolean;
  /** `l`: the diff body draws line-number gutters. */
  readonly showLineNumbers: boolean;
  /** `a`: the full-page notes (thread) rail is shown. */
  readonly showNotes: boolean;
  /** `t`: the hunk diff theme; null = the component default. */
  readonly theme: HunkDiffThemeName | null;
  /** `z`: git's default hunk context, or the patch re-derived with `EXPANDED_CONTEXT_LINES`. */
  readonly context: "default" | "expanded";
  /** `v`: an active hunk-range selection anchored at a hunk index; null when none. */
  readonly selection: { readonly anchor: number } | null;
  /** Last `/` file-search query (prefills the next search). */
  readonly search: string;
  /** The line cursor (`i`, a click or a drag): a line of the file's diff, its side, and the selection anchor; null in the hunk mode. */
  readonly cursor: ReviewCursor | null;
  /** Paths of the files marked viewed (`m`); kept for the session. */
  readonly viewed: readonly string[];
}

/** The hunk being edited: its worktree file, new-side range, and the text it opened with. */
export interface ReviewEditState {
  readonly filePath: string;
  readonly start: number;
  readonly count: number;
  /** The on-disk region when the buffer opened; a save refuses if it changed since. */
  readonly original: string;
}

/**
 * App-level state shared through context. Local component state stays
 * local; anything crossing panels (selection, filter, live data) lives here.
 */
export interface AppState {
  readonly store: TuiStore;
  readonly actor: string;
  /** Attachment-image cell size; resolved once at boot (flag > config > default). */
  readonly imageSize: ImageSize;
  readonly board: Board;
  readonly stale: boolean;
  readonly view: ViewKind;
  /** The left nav rail is hidden (`\` toggles it); every view gets its columns back. */
  readonly navHidden: boolean;
  readonly helpOpen: boolean;
  readonly filter: FilterKind;
  readonly search: string;
  /** Highlighted row index into the filtered list. */
  readonly selected: number;
  /** Task-modal issue id, when the in-place editor overlay is open. */
  readonly modalId: string | null;
  /** Command palette (`:`) visibility. */
  readonly paletteOpen: boolean;
  /** Detail pane issue id, when open. */
  readonly detailId: string | null;
  readonly composer: ComposerState;
  /** Kanban selection: column and row within the column. */
  readonly boardSel: { readonly col: number; readonly row: number };
  /** Graph view center issue. */
  readonly graphId: string | null;
  /** Graph view walk index across center+tree rows. */
  readonly graphWalk: number;
  /** Insights selection: panel and row within the panel. */
  readonly insightsSel: { readonly panel: number; readonly row: number };
  /** Configured WIP limit for the In-Progress column warning; null = off. */
  readonly wipLimit: number | null;
  /** Diff-modal visibility (diff view variant rendered as overlay). */
  readonly diffOpen: boolean;
  /** Live review session for the diff/artifact/task views; null until opened. */
  readonly review: ReviewState | null;
  /**
   * Review bundle: the ordered task ids of `tk review a b c` (deep link
   * `?review=a,b,c`), meant as the review filter on the task view's TASKS
   * column (spec R79–R82). Null = no filter.
   */
  readonly reviewFilter: readonly string[] | null;
  /** With a bundle set: the TASKS column lists only the bundle (`review`, the default) or every working task (`all`). */
  readonly tasksFilter: TasksFilter;
  /** The task view's main-column tab (R83); every task opens on `evidence`. */
  readonly taskTab: MainTab;
  /** The artifact view's target; null = the review's selected file. */
  readonly artifact: ArtifactTarget | null;
  /** The annotator's document; null = the description of the task the task view shows. */
  readonly annotate: AnnotateTarget | null;
  /** The approval gate of `tk annotate`; null = an ordinary session. */
  readonly gate: GateSession | null;
  /** A view's own text input (the annotator's comment box or search line) has the keys: the shell keeps out. */
  readonly inputCaptured: boolean;
  /** The cross-project Inbox (`5`): rows, filter and registry; `enabled` false without a daemon source. */
  readonly inbox: InboxViewState;
  readonly toast: string | null;
}

export interface AppActions {
  readonly refresh: () => Promise<void>;
  readonly setView: (view: ViewKind) => void;
  /** Inbox project filter: a registry key, or null for all projects. */
  readonly setInboxFilter: (key: string | null) => void;
  readonly toggleNav: () => void;
  readonly toggleHelp: () => void;
  readonly openModal: (id: string) => void;
  readonly closeModal: () => void;
  readonly setPaletteOpen: (open: boolean) => void;
  readonly requestConfirm: (request: ConfirmRequest) => void;
  readonly setFilter: (filter: FilterKind) => void;
  readonly setSearch: (search: string) => void;
  readonly setSelected: (index: number) => void;
  readonly closeDetail: () => void;
  readonly openDetail: (id: string) => void;
  /** Retarget the task view (`5`) to `id` without leaving it; closes the diff modal (R34 TASKS column, `[` / `]`). */
  readonly openTask: (id: string) => void;
  /** Set (or with null / an empty list, clear) the review bundle behind the TASKS column's review filter. */
  readonly setReviewFilter: (ids: readonly string[] | null) => void;
  /** Flip the TASKS column between the review bundle and all working tasks (no-op without a bundle). */
  readonly setTasksFilter: (filter: TasksFilter) => void;
  /** Select the task view's main-column tab (Evidence | Diff | Comments). */
  readonly setTaskTab: (tab: MainTab) => void;
  readonly openComposer: (mode: Exclude<ComposerMode, "closed">, forId?: string | null, initial?: string) => void;
  readonly closeComposer: () => void;
  /** WORKSPC `C` (11-05): `commitWorktree` — git commit --all in the task worktree, never pushed. */
  readonly commitTask: (id: string, message: string) => Promise<void>;
  /** WORKSPC `P` (11-05): `prCreate`, the same path as `tk pr create <id>`. */
  readonly openPr: (id: string) => Promise<void>;
  readonly setStatus: (id: string, status: string) => Promise<void>;
  /** The reviewer's verdict on one task (R78): the status transition to approved / rejected. Resolves false when it was refused. */
  readonly setVerdict: (id: string, status: "approved" | "rejected") => Promise<boolean>;
  readonly claim: (id: string) => Promise<void>;
  readonly comment: (id: string, body: string) => Promise<void>;
  readonly create: (title: string, priority: number, labels: readonly string[]) => Promise<void>;
  readonly update: (id: string, patch: UpdatePatch) => Promise<void>;
  readonly assign: (id: string, assignee: string | null) => Promise<void>;
  readonly setPriority: (id: string, priority: number) => Promise<void>;
  readonly labelAdd: (id: string, label: string) => Promise<void>;
  readonly labelRemove: (id: string, label: string) => Promise<void>;
  /** Move the issue into the active sprint, or back to the backlog when already there. */
  readonly sprintToggle: (id: string) => Promise<void>;
  readonly depAdd: (id: string, target: string, type?: string) => Promise<void>;
  readonly depRemove: (id: string, target: string) => Promise<void>;
  readonly setBoardSel: (sel: { readonly col: number; readonly row: number }) => void;
  readonly setGraphWalk: (index: number) => void;
  readonly setGraphId: (id: string | null) => void;
  readonly setInsightsSel: (sel: { readonly panel: number; readonly row: number }) => void;
  readonly openGraph: (id: string) => void;
  readonly openDiffModal: () => void;
  readonly closeDiffModal: () => void;
  /**
   * Open the file-scoped diff modal over the current view at `path` (repo-relative;
   * null → the first file still needing review, else the first file) and `hunkIndex`.
   */
  readonly openDiffModalAt: (path: string | null, hunkIndex: number | null) => void;
  /** Open the artifact view (D-05) on a file or an evidence blob of the review's task; a markdown file opens in the annotator. */
  readonly openArtifact: (target: ArtifactTarget) => void;
  /** Open the annotator on a task's description or a markdown file in its worktree. */
  readonly openAnnotate: (target: AnnotateTarget) => void;
  /** Hand every key to a view's own text input (true) or give them back (false). */
  readonly setInputCaptured: (captured: boolean) => void;
  /** The annotator's a / c / d: a review thread with a quote anchor on the task. */
  readonly createNote: (issueId: string, input: NoteInput) => Promise<void>;
  /** Edit a note's text; a note already sent becomes new again (E sends it once more). */
  readonly editNote: (issueId: string, threadId: string, commentId: string, body: string) => Promise<void>;
  /** Remove notes (dismissed: kept on the record, gone from the document). */
  readonly removeNotes: (issueId: string, threadIds: readonly string[]) => Promise<void>;
  /** E / R: send these notes to the agent (review.send); `resend` reopens sent ones first. */
  readonly sendNotes: (issueId: string, threadIds: readonly string[], resend: boolean) => Promise<void>;
  /**
   * The gate's end: `approved` sends the open notes (`ids`) and sets the task
   * approved, `annotated` sends them, `dismissed` sends nothing; the decision
   * is recorded for the gating session and reported to `GateSession.onDecision`.
   */
  readonly gateFinish: (issueId: string, decision: GateDecision, ids: readonly string[], feedback: string, about: { readonly context: string; readonly target: string }) => Promise<void>;
  /** Open (or re-target) the live review session for one issue. */
  readonly openReview: (id: string | null) => void;
  /** Load (or retarget) the review session without changing the view. */
  readonly ensureReview: (id: string) => void;
  readonly setReviewLayout: (layout: "unified" | "split") => void;
  readonly setReviewFile: (index: number) => void;
  readonly setReviewHunk: (index: number | null) => void;
  readonly setReviewThread: (index: number) => void;
  /**
   * Open the review composer against the current selection: `comment` on the
   * selected hunk's line (or the selected evidence entry), `file` on the whole
   * file (line null), `reply` / `edit` on the selected thread. A `placement`
   * (the artifact view) overrides the selection for `comment` / `file`.
   */
  readonly openReviewComposer: (kind: "comment" | "file" | "reply" | "edit", placement?: ReviewPlacement) => void;
  /** Apply the open review composer: create thread, append reply, or edit comment. */
  readonly submitReview: (body: string) => Promise<void>;
  /**
   * Apply the selected comment's lifecycle control for `key`: `done` → resolved,
   * `remove` → dismissed — or reopen when the comment is already resolved/dismissed.
   */
  readonly setReviewThreadStatus: (key: "done" | "remove") => Promise<void>;
  /** Explicit batched send of every open comment of the review's task to the agent; never per-comment. */
  readonly sendReviewComments: () => Promise<void>;
  /** Open the inline edit buffer over the selected hunk's new-side lines. */
  readonly openHunkEdit: () => Promise<void>;
  /** Write the buffer into the worktree file (guarded, stale-checked) and re-derive the diff. */
  readonly saveHunkEdit: (next: string) => Promise<void>;
  /** Close the edit buffer without writing. */
  readonly cancelHunkEdit: () => void;
  /** Flip the review's view toggles (files pane, line numbers, notes rail, theme). */
  readonly setReviewView: (patch: Partial<Pick<ReviewState, "showFiles" | "showLineNumbers" | "showNotes" | "theme">>) => void;
  /** Toggle default/expanded context and re-derive the patch with it (whole diff). */
  readonly toggleReviewContext: () => Promise<void>;
  /** Select the next changed file (wrapping) whose path contains the query, case-insensitive; toasts on no match. */
  readonly searchReviewFiles: (query: string) => void;
  /** Set (or with null, leave) the line cursor mode of the diff review. */
  readonly setReviewCursor: (cursor: ReviewCursor | null) => void;
  /** Mark a file viewed, or unmark it. */
  readonly toggleReviewViewed: (path: string) => void;
  /** Open the composer for a note on diff lines, a file or the whole change (`c` / `C` / `N`): the thread is created with its anchor. */
  readonly openDiffNoteComposer: (note: Omit<DiffNoteInput, "body">) => void;
  /** Start a hunk-range selection anchored at a hunk index, or clear it with null. */
  readonly setReviewSelection: (anchor: number | null) => void;
  /** Copy the selected hunks (else the selected hunk, else the file patch) through the injected clipboard writer. */
  readonly copyReviewSelection: (copy: (text: string) => boolean) => void;
  readonly notify: (message: string) => void;
  readonly quit: () => void;
}

export interface AppContextValue {
  readonly state: AppState;
  readonly actions: AppActions;
  /** Last watch event, for the statusbar pulse. */
  readonly lastEvent: WatchEvent | null;
}

export const AppContext = createContext<AppContextValue | null>(null);

export const useApp = (): AppContextValue => {
  const value = useContext(AppContext);
  if (value === null) throw new Error("AppContext used outside provider");
  return value;
};