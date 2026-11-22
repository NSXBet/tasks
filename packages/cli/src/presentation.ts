import { writeSync } from "node:fs";
import { exit } from "node:process";
import { isSvgMime, rasterizeSvg, SVG_RASTER_HINT, terminalImageEscape, terminalImageKind, type TerminalImageIO } from "@tasks/terminal-image";
import type { Agent, Issue, IssueAttachment, IssuePathAttachment, Metadata, Run } from "@tasks/domain";
import { HANDOFF_LEAD, agentLine, commentSummary, commentsLine, evidenceKindOf, isBlobAttachment, prLine, readPrRecord, reviewDoors, statCardLine, type ChangesView, type Handoff, type PrRecord, type ReviewDoors } from "@tasks/domain";
import type { ActivityRow, BlobContent, ChangesetPayload, InboxEntry, LeaseRow, ReviewCommentCard, ReviewCommentCounts, RuntimeRow } from "@tasks/surface";
import { reviewComments } from "@tasks/surface";
import type { IssueTree, TreeNode } from "./tree.js";

const iso = (value: Date | null): string | null => value?.toISOString() ?? null;

/* ------------------------------------------------------------------ */
/* Color layer — zero-dependency ANSI, disabled when not a TTY or      */
/* NO_COLOR is set (https://no-color.org).                             */
/* ------------------------------------------------------------------ */

const paint = process.stdout.isTTY && !process.env["NO_COLOR"];
const wrap = (code: string) => (text: string): string => (paint ? `${code}${text}[0m` : text);
export const bold = wrap("[1m");
export const dim = wrap("[2m");
export const italic = wrap("[3m");
export const red = wrap("[31m");
export const green = wrap("[32m");
export const yellow = wrap("[33m");
export const blue = wrap("[34m");
export const magenta = wrap("[35m");
export const cyan = wrap("[36m");
export const white = wrap("[37m");

/* ------------------------------------------------------------------ */
/* Icons — mirrors bd's status legend.                                 */
/* ------------------------------------------------------------------ */

const STATUS_ICON: Readonly<Record<string, string>> = {
  open: "○",
  in_progress: "◐",
  "ready-to-review": "🔍",
  approved: "✓",
  rejected: "✗",
  blocked: "●",
  closed: "✓",
  archived: "▦",
  pinned: "📌",
  hooked: "◇",
};
const statusIcon = (status: string): string => STATUS_ICON[status] ?? "○";
const statusColored = (status: string): string => {
  const icon = statusIcon(status);
  if (status === "closed") return green(icon);
  if (status === "archived") return dim(icon);
  if (status === "ready-to-review") return magenta(icon);
  if (status === "approved") return green(icon);
  if (status === "rejected") return red(icon);
  if (status === "deferred") return cyan(icon);
  return icon;
};

const PRIORITY_COLOR: ReadonlyArray<(text: string) => string> = [red, red, yellow, white, dim];
export const priorityBadge = (priority: number): string => {
  const label = `● P${priority}`;
  return (PRIORITY_COLOR[Math.min(Math.max(priority, 0), 4)] ?? white)(label);
};

const TYPE_COLOR: Readonly<Record<string, (text: string) => string>> = {
  bug: red, epic: magenta, feature: cyan, chore: dim, task: blue,
};
export const typeBadge = (type: string): string => (TYPE_COLOR[type] ?? blue)(`[${type}]`);

export const statusLabel = (status: string): string => {
  const upper = status.toUpperCase();
  if (status === "closed") return green(upper);
  if (status === "in_progress") return yellow(upper);
  if (status === "blocked") return red(upper);
  if (status === "deferred") return cyan(upper);
  return white(upper);
};

/* ------------------------------------------------------------------ */
/* Wire format — unchanged JSON contract.                              */
/* ------------------------------------------------------------------ */

/** Reads the pinned base SHA out of `metadata["changeset"]` for the wire; null when absent. */
const wireChangesetBase = (metadata: Metadata): string | null => {
  const changeset = metadata["changeset"];
  if (changeset === null || typeof changeset !== "object" || Array.isArray(changeset)) return null;
  const base = (changeset as Record<string, unknown>)["base"];
  return typeof base === "string" && base !== "" ? base : null;
};

export function issueWire(issue: Issue): Record<string, unknown> {
  return {
    schema_version: 1, _type: "issue", id: issue.id, title: issue.title, description: issue.description,
    status: issue.status, priority: issue.priority, issue_type: issue.type, owner: issue.owner,
    assignee: issue.assignee, created_by: issue.createdBy, created_at: issue.createdAt.toISOString(),
    updated_at: issue.updatedAt.toISOString(), started_at: iso(issue.startedAt), closed_at: iso(issue.closedAt),
    due_at: iso(issue.dueAt), defer_until: iso(issue.deferUntil), parent: issue.parentId, sprint: issue.sprintId, labels: [...issue.labels],
    notes: issue.notes, design: issue.design, acceptance_criteria: issue.acceptanceCriteria, estimated_minutes: issue.estimate,
    spec_id: issue.specId, external_ref: issue.externalRef, branch: issue.branch,
    worktree: typeof issue.metadata["worktree"] === "string" ? issue.metadata["worktree"] : null,
    changeset: { base: wireChangesetBase(issue.metadata) },
    metadata: issue.metadata,
    attachments: issue.attachments.map((attachment) => (isBlobAttachment(attachment) ? { ...attachment } : { path: attachment.path, metadata: attachment.metadata })),
    dependencies: issue.dependencies.map((edge) => ({ issue_id: edge.issueId, depends_on_id: edge.target, type: edge.type, created_at: edge.createdAt.toISOString(), created_by: edge.createdBy, metadata: edge.metadata })),
    dependency_count: issue.dependencyCount, dependent_count: issue.dependentCount,
    comments: issue.comments.map((comment) => ({ id: comment.id, issue_id: comment.issueId, author: comment.author, text: comment.text, created_at: comment.createdAt.toISOString() })),
    comment_count: issue.commentCount,
  };
}

/* ------------------------------------------------------------------ */
/* Human formatters — colored, icon-first, bd-style.                   */
/* ------------------------------------------------------------------ */

const date = (value: Date | null): string => (value === null ? "" : value.toISOString().slice(0, 10));
const datetime = (value: Date): string => value.toISOString().slice(0, 16).replace("T", " ");
const RULE = dim("─".repeat(80));
export const LEGEND = dim(`Status: ${statusIcon("open")} open  ${statusIcon("in_progress")} in_progress  ${statusIcon("blocked")} blocked  ${statusIcon("closed")} closed  ${statusIcon("deferred")} deferred  ${statusIcon("archived")} archived`);

const indent = (text: string, pad = "  "): string => text.split("\n").map((line) => (line === "" ? "" : pad + line)).join("\n");
const field = (name: string, value: string): string => `${dim(name.padEnd(12))} ${value}`;

/** Top-level CLI error: red ✗ header on the first line, remaining lines (hints, next steps) indented and left plain so embedded color codes still line up. */
export function formatError(message: string): string {
  const [head, ...rest] = message.split("\n");
  const body = rest.join("\n");
  return rest.length === 0 ? `${red(bold("✗"))} ${head}` : `${red(bold("✗"))} ${head}\n${indent(body)}`;
}

/** One issue per line: icon + id + priority + [type] + title, with summary + legend. */
function formatIssueList(issues: readonly Issue[], summary: (issues: readonly Issue[]) => string, webBase?: string, workspace?: string): string {
  const lines = issues.map((issue) => {
    const type = issue.type === "task" ? "" : ` ${typeBadge(issue.type)}`;
    const labels = issue.labels.length === 0 ? "" : dim(`  ${issue.labels.map((label) => `#${label}`).join(" ")}`);
    return `${statusColored(issue.status)} ${cyan(issue.id)} ${priorityBadge(issue.priority)}${type} ${issue.title}${labels}`;
  });
  const doors = webBase === undefined ? [] : [formatDoors(reviewDoors("<id>", webBase, workspace)), ""];
  return [...lines, "", RULE, summary(issues), "", ...doors, LEGEND].join("\n");
}

/** The two review doors on one line: the TUI command and the web URL. */
export const formatDoors = (doors: ReviewDoors): string => `${dim("review")} ${cyan(doors.tui)} ${dim("·")} ${cyan(doors.web)}`;

/** Doors footer lines for a non-empty listing: a blank separator + the `<id>` doors template; nothing without a base. */
const doorsFooter = (webBase: string | undefined, workspace?: string): string[] => webBase === undefined ? [] : ["", formatDoors(reviewDoors("<id>", webBase, workspace))];

export function formatList(issues: readonly Issue[], webBase?: string, workspace?: string): string {
  return formatIssueList(issues, (items) => {
    const open = items.filter((issue) => issue.status === "open").length;
    const wip = items.filter((issue) => issue.status === "in_progress").length;
    return `Total: ${items.length} issues (${open} open, ${wip} in progress)`;
  }, webBase, workspace);
}

export function formatReady(issues: readonly Issue[], webBase?: string, workspace?: string): string {
  if (issues.length === 0) return `${yellow("No ready issues")} — everything is blocked or in progress`;
  return formatIssueList(issues, (items) => green(`Ready: ${items.length} issues with no active blockers`), webBase, workspace);
}

export function formatBlocked(issues: readonly Issue[], all: readonly Issue[], webBase?: string, workspace?: string): string {
  if (issues.length === 0) return green("No blocked issues 🎉");
  const lines = issues.map((issue) => {
    const blockers = issue.dependencies
      .filter((edge) => edge.type === "blocks")
      .map((edge) => all.find((other) => other.id === edge.target))
      .filter((other): other is Issue => other !== undefined && other.status !== "closed");
    const head = `${statusColored("blocked")} ${priorityBadge(issue.priority)} ${cyan(issue.id)}: ${issue.title}`;
    return blockers.length === 0 ? head : `${head}\n${dim(`  Blocked by ${blockers.length} open dependencies: [${blockers.map((other) => other.id).join(", ")}]`)}`;
  });
  return [`🚫 ${bold(red(`Blocked issues (${issues.length})`))}:`, "", ...lines, ...doorsFooter(webBase, workspace)].join("\n");
}

function formatSection(title: string, body: string): string {
  return `${bold(title)}\n${indent(body)}`;
}

const kB = (bytes: number): string => `${(bytes / 1024).toFixed(1)} kB`;

/** ATTACHMENTS lists path refs; EVIDENCES lists ingested blobs (evidence kind first), images inlined when bytes were provided. */
/**
 * SVG evidence has no terminal encoding, so on an inline-image terminal each
 * SVG blob is swapped for its PNG rasterization (mime `image/png`) before
 * `formatAttachments` paints it. Blobs that cannot be rasterized keep their
 * SVG bytes and render as the name-plus-hint fallback. Elsewhere (pipes, plain
 * terminals) nothing is rasterized: there is nothing to paint.
 */
export const rasterizeSvgImages = async (
  images: ReadonlyMap<string, BlobContent>,
  deps: { readonly io?: TerminalImageIO; readonly rasterize?: (bytes: Uint8Array) => Promise<Uint8Array | null> } = {},
): Promise<ReadonlyMap<string, BlobContent>> => {
  if (terminalImageKind(deps.io ?? { env: process.env, isTTY: Boolean(process.stdout.isTTY) }) === null) return images;
  const rasterize = deps.rasterize ?? ((bytes: Uint8Array) => rasterizeSvg(bytes));
  const out = new Map<string, BlobContent>();
  for (const [id, content] of images) {
    const png = isSvgMime(content.meta.mime) ? await rasterize(content.bytes) : null;
    out.set(id, png === null ? content : { meta: { ...content.meta, mime: "image/png" }, bytes: png });
  }
  return out;
};

export function formatAttachments(attachments: readonly IssueAttachment[], images: ReadonlyMap<string, BlobContent> = new Map(), io?: TerminalImageIO): string {
  const paths = attachments.filter((attachment): attachment is IssuePathAttachment => !isBlobAttachment(attachment));
  const blobs = attachments.filter(isBlobAttachment);
  const evidences = blobs.filter((blob) => blob.kind === "evidence");
  const inline = blobs.filter((blob) => blob.kind !== "evidence");
  const lines: string[] = [];
  lines.push(`${bold("ATTACHMENTS:")} ${paths.length === 0 ? dim("(none)") : paths.map((attachment) => cyan(attachment.path)).join(", ")}`);
  // An evidence blob tagged with a kind (`--kind mock|before|after`) carries it after the size: `shot.png (ev-a1b2c3, 4.2 kB) · after`.
  const blobLine = (blob: (typeof blobs)[number]): string => {
    const evidenceKind = blob.kind === "evidence" ? evidenceKindOf(blob) : null;
    return `${blob.kind === "evidence" ? "" : `${dim("inline")} `}${cyan(`${blob.name} (${blob.id}, ${kB(blob.size)})`)}${evidenceKind === null ? "" : ` · ${evidenceKind}`}`;
  };
  const evidenceLines: string[] = [];
  for (const blob of evidences) {
    evidenceLines.push(blobLine(blob));
    const content = images.get(blob.id);
    if (content !== undefined && content.meta.mime.startsWith("image/")) {
      // Raw SVG never reaches the terminal: it is either rasterized upstream
      // (`rasterizeSvgImages`) or shown as a hint.
      const svg = isSvgMime(content.meta.mime);
      const escape = svg ? null : terminalImageEscape({ bytes: content.bytes, name: content.meta.name, mime: content.meta.mime }, io);
      const capable = terminalImageKind(io ?? { env: process.env, isTTY: Boolean(process.stdout.isTTY) }) !== null;
      if (escape === null) evidenceLines.push(dim(`  (${content.meta.mime}; ${svg && capable ? SVG_RASTER_HINT : "terminal lacks inline-image support"})`));
      else evidenceLines.push(escape);
    }
  }
  lines.push(`${bold(`EVIDENCES (${evidences.length})`)}\n${indent(evidenceLines.length === 0 ? dim("(none)") : evidenceLines.join("\n"))}`);
  if (inline.length > 0) lines.push(`${bold(`INLINE (${inline.length})`)}\n${indent(inline.map(blobLine).join("\n"))}`);
  return lines.join("\n");
}

const REVIEW_GLYPH: Readonly<Record<ReviewCommentCard["status"], string>> = { resolved: green("✓"), open: "○", sent: cyan("→"), dismissed: dim("–") };

/** First line of a reviewer-authored body with C0 control characters (incl. ESC) removed (T-03-08). */
// eslint-disable-next-line no-control-regex
const safeFirstLine = (body: string): string => (body.split(/\r?\n/, 1)[0] ?? "").replace(/[\u0000-\u001f\u007f]/g, "");

/** One REVIEW row: status glyph, location, author, body's first line. */
const formatReviewCard = (card: ReviewCommentCard): string => `${REVIEW_GLYPH[card.status]} ${cyan(safeFirstLine(card.location))}  ${green(safeFirstLine(card.author))}  ${safeFirstLine(card.body)}`;

/** `REVIEW (n) · All resolved | N open · K ✓` — shared by `tk show` and `tk comments`. */
const reviewHeader = (n: number, counts: ReviewCommentCounts): string => `REVIEW (${n}) · ${counts.allResolved ? "All resolved" : counts.label}`;

export function formatShow(issue: Issue, images: ReadonlyMap<string, BlobContent> = new Map(), changeset: ChangesetPayload | null = null, doors: ReviewDoors = reviewDoors(issue.id), cached: ChangesView | null = null): string {
  const head = `${statusColored(issue.status)} ${cyan(issue.id)} · ${bold(issue.title)}   [${priorityBadge(issue.priority)} · ${statusLabel(issue.status)}]`;
  const meta = [issue.owner === null ? null : `Owner: ${issue.owner}`, issue.assignee === null ? null : `Assignee: ${issue.assignee}`, `Type: ${issue.type}`, issue.estimate === null ? null : `Estimate: ${issue.estimate}m`].filter(Boolean).join(" · ");
  const dates = [field("Created:", date(issue.createdAt)), issue.startedAt === null ? null : field("Started:", date(issue.startedAt)), field("Updated:", date(issue.updatedAt)), issue.closedAt === null ? null : field("Closed:", date(issue.closedAt)), issue.dueAt === null ? null : field("Due:", date(issue.dueAt)), issue.deferUntil === null ? null : field("Deferred:", date(issue.deferUntil))].filter(Boolean).join("  ");
  const sections: string[] = [head, dim(meta), dim(dates)];
  const agent = agentLine(issue);
  const reviewRecord = reviewComments(issue);
  const counts = reviewRecord.counts;
  const summary = reviewRecord.comments.length === 0
    ? commentSummary(issue)
    : { total: Math.max(issue.commentCount, issue.comments.length), open: counts.unresolved, resolved: counts.resolved, dismissed: counts.dismissed, allResolved: counts.allResolved };
  const review = [agent === null ? null : agent, formatDoors(doors), commentsLine(summary)].filter((line): line is string => line !== null);
  sections.push(review.join("\n"));
  if (reviewRecord.comments.length > 0) {
    sections.push(formatSection(reviewHeader(reviewRecord.comments.length, counts), reviewRecord.comments.map(formatReviewCard).join("\n")));
  }
  sections.push(formatSection("DESCRIPTION", issue.description.trim() === "" ? dim("(none)") : issue.description.trimEnd()));
  if (issue.labels.length > 0) sections.push(`${bold("LABELS:")} ${issue.labels.map((label) => magenta(`#${label}`)).join(" ")}`);
  if (issue.design !== null) sections.push(formatSection("DESIGN", issue.design.trimEnd()));
  if (issue.acceptanceCriteria !== null) sections.push(formatSection("ACCEPTANCE CRITERIA", issue.acceptanceCriteria.trimEnd()));
  if (issue.notes !== null) sections.push(formatSection("NOTES", issue.notes.trimEnd()));
  if (issue.branch !== null) {
    const recordedWorktree = typeof issue.metadata["worktree"] === "string" ? issue.metadata["worktree"] : null;
    const recordedChangeset = issue.metadata["changeset"];
    const recordedBase = recordedChangeset !== null && typeof recordedChangeset === "object" && !Array.isArray(recordedChangeset) && typeof (recordedChangeset as Record<string, unknown>)["base"] === "string" ? (recordedChangeset as Record<string, unknown>)["base"] as string : null;
    const shownBase = recordedBase;
    const shownWorktree = recordedWorktree;
    sections.push([`${bold("BRANCH:")} ${cyan(issue.branch)}`, shownBase === null ? dim(field("BASE:", "(unpinned)")) : `${field("BASE:", shownBase)}`, shownWorktree === null ? dim(field("WORKTREE:", "(none)")) : `${field("WORKTREE:", shownWorktree)}`].filter(Boolean).join("\n"));
    if (changeset !== null && changeset.commits.length > 0) sections.push(formatSection(`COMMITS (${changeset.commits.length})`, changeset.commits.map((commit) => `${cyan(commit.sha)} ${commit.subject}`).join("\n")));
    if (changeset !== null && changeset.files.length > 0) sections.push(formatSection(`FILES (${changeset.files.length})`, changeset.files.map((file) => `${file.status === "A" ? green("A") : file.status === "D" ? red("D") : file.status.startsWith("R") ? magenta("R") : yellow(file.status)} ${file.path}`).join("\n")));
    // PR-03: branch out of reach → the cached finish-report stat card replaces the commit/file listing.
    if (changeset === null && cached !== null) sections.push(formatSection("CHANGES", dim(statCardLine(cached))));
  }
  const rounds = Array.isArray(issue.metadata["rounds"]) ? (issue.metadata["rounds"] as readonly unknown[]) : [];
  if (rounds.length > 0) sections.push(formatSection(`EARLIER ROUNDS (${rounds.length})`, rounds.map((entry) => {
    const round = entry !== null && typeof entry === "object" ? entry as Record<string, unknown> : {};
    const obj = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
    const landed = obj(round["landed"]); const outside = obj(round["landedOutside"]); const changeset = obj(round["changeset"]);
    const sha = (value: unknown): string => typeof value === "string" ? value.slice(0, 7) : "?";
    const how = typeof landed["commit"] === "string" ? `landed ${sha(landed["commit"])} on ${String(landed["baseBranch"] ?? "base")} (${String(landed["strategy"] ?? "?")})` : typeof outside["commit"] === "string" ? `landed outside tk close ${sha(outside["commit"])}` : "landed";
    const counts = obj(changeset["counts"]);
    const stat = typeof counts["additions"] === "number" ? ` · +${String(counts["additions"])} \u2212${String(counts["deletions"] ?? 0)}` : "";
    return `${bold(`round ${String(round["round"] ?? "?")}`)} ${how}${typeof round["base"] === "string" ? ` · base ${sha(round["base"])}` : ""}${stat}${typeof round["reopenedAt"] === "string" ? dim(` · reopened ${String(round["reopenedAt"]).slice(0, 10)}`) : ""}`;
  }).join("\n")));
  if (issue.attachments.length > 0) sections.push(formatAttachments(issue.attachments, images));
  if (issue.dependencies.length > 0) sections.push(formatSection("DEPENDENCIES", issue.dependencies.map((edge) => `→ ${cyan(edge.target)} (${edge.type})`).join("\n")));
  if (issue.parentId !== null) sections.push(`${bold("PARENT:")} ${cyan(issue.parentId)}`);
  if (issue.comments.length > 0) sections.push(formatSection(`COMMENTS (${issue.comments.length})`, issue.comments.map((comment) => `${dim(datetime(comment.createdAt))} ${green(comment.author)}\n${indent(comment.text.trimEnd())}`).join("\n\n")));
  return sections.join("\n\n");
}

/** `tk comments <id>`: header plus one row per review comment (dim id, glyph, location, author, body). */
export function formatReviewComments(id: string, result: { readonly comments: readonly ReviewCommentCard[]; readonly counts: ReviewCommentCounts }): string {
  if (result.comments.length === 0) return dim(`No review comments on ${id}`);
  return [bold(reviewHeader(result.comments.length, result.counts)), ...result.comments.map((card) => `  ${dim(safeFirstLine(card.id))} ${formatReviewCard(card)}`)].join("\n");
}

/** `tk comments send`: the batch handed to the agent, one card per line, then the remaining counts. */
export function formatReviewSend(id: string, result: { readonly sent: readonly ReviewCommentCard[]; readonly counts: ReviewCommentCounts }): string {
  if (result.sent.length === 0) return dim(`Nothing open to send on ${id}`);
  return [
    green(`✓ Sent ${result.sent.length} comment(s) to the agent on ${id}`),
    ...result.sent.map((card) => `  ${cyan(safeFirstLine(card.location))}  ${green(safeFirstLine(card.author))}  ${safeFirstLine(card.body)}`),
    dim(result.counts.label),
  ].join("\n");
}

/** `tk comments resolve|dismiss|reopen`: confirmation line, then the refreshed list. */
export function formatReviewStatus(op: "resolve" | "dismiss" | "reopen", cid: string, id: string, result: { readonly comments: readonly ReviewCommentCard[]; readonly counts: ReviewCommentCounts }): string {
  const safe = safeFirstLine(cid);
  const line = op === "resolve" ? green(`✓ Resolved ${safe}`) : op === "dismiss" ? yellow(`✕ Dismissed ${safe}`) : cyan(`↺ Reopened ${safe}`);
  return `${line}\n${formatReviewComments(id, result)}`;
}

/**
 * `tk finish` confirmation: status line plus the stat card (PR-02) — counts and the changes-view links, never a diff —
 * then the recorded PR (`PR #7 · open · <url>`) or the `next: tk pr create <id>` hint (11-03). Reads the local
 * mirror only; never runs gh.
 */
/** A branch behind its base: `{ behind, baseBranch }` (only ever built when behind > 0). */
export interface BehindNote { readonly behind: number; readonly baseBranch: string }
/** One dim line telling a reader the branch is behind its base and how to update it. */
export const behindLine = (id: string, note: BehindNote): string => dim(`behind ${note.baseBranch} by ${note.behind} commit${note.behind === 1 ? "" : "s"}; run \`tk sync ${id}\` to update`);

/** `tk sync <id>`: the report (--check) or the outcome of an update/continue/abort. */
export const formatSyncReport = (r: { readonly id: string; readonly branch: string; readonly baseBranch: string; readonly ahead: number; readonly behind: number; readonly conflicts: boolean; readonly conflictFiles: readonly string[]; readonly worktree: string | null; readonly inProgress: boolean }): string => {
  const head = `${cyan(r.id)} ${dim(r.branch)} vs ${r.baseBranch}: ${r.ahead} ahead, ${r.behind} behind`;
  if (r.inProgress) return `${head}\n${yellow("sync rebase in progress")} in ${r.worktree ?? "(worktree)"}; resolve and \`git add\` the files, then \`tk sync ${r.id} --continue\` (or \`tk sync ${r.id} --abort\`)`;
  const next = r.behind === 0 ? green("up to date") : r.conflicts ? `${yellow("update would conflict")} in ${r.conflictFiles.join(", ") || "(unknown files)"}` : `${green("update is clean")}; run \`tk sync ${r.id}\``;
  return `${head}\n${next}${r.worktree === null ? `\n${yellow("worktree is gone")}; \`tk work ${r.id}\` recreates it before an update` : ""}`;
};

export const formatSyncResult = (r: { readonly issue: Issue; readonly state: string; readonly baseBranch: string; readonly worktree: string; readonly behindBefore: number; readonly conflictFiles: readonly string[]; readonly conflictHunks?: Readonly<Record<string, number>>; readonly base: string | null }): string => {
  const id = r.issue.id;
  if (r.state === "current") return `${green("\u2713")} ${cyan(id)} is already up to date with ${r.baseBranch}`;
  if (r.state === "aborted") return `${green("\u2713")} aborted the sync of ${cyan(id)}; the branch is back where it was`;
  if (r.state === "done") return `${green("\u2713 Synced")} ${cyan(id)} onto ${r.baseBranch}${r.base === null ? "" : dim(` (base ${r.base.slice(0, 9)})`)}`;
  return [
    `${yellow("conflict")} syncing ${cyan(id)} onto ${r.baseBranch}; the rebase is left in progress in ${r.worktree}`,
    ...r.conflictFiles.map((file) => { const n = r.conflictHunks?.[file]; return n === undefined ? `  ${file}` : `  ${file} ${dim(`(${n} hunk${n === 1 ? "" : "s"})`)}`; }),
    `next: resolve the files and \`git add\` them, then \`git rebase --continue\` (or \`tk sync ${id} --continue\`, which also re-pins); or \`tk sync ${id} --abort\``,
  ].join("\n");
};

export const formatFinish = (issue: Issue, view: ChangesView | null = null, handoff: Handoff | null = null, io?: HyperlinkIO, behind: BehindNote | null = null): string => {
  const pr = readPrRecord(issue.metadata);
  return confirmation("Finished", issue) + (view === null ? "" : `\n${dim(statCardLine(view))}`) + (behind === null ? "" : `\n${behindLine(issue.id, behind)}`) + `\n${pr !== null ? prLine(pr) : dim(`next: tk pr create ${issue.id}`)}`
    + (handoff === null ? "" : `\n${formatHandoff(handoff, io)}`);
};

/** What decides whether the terminal renders OSC 8 hyperlinks; injectable for tests. */
export interface HyperlinkIO { readonly env: Readonly<Record<string, string | undefined>>; readonly isTTY: boolean }

/**
 * Whether stdout is a terminal known to render OSC 8 hyperlinks. `FORCE_HYPERLINK`
 * (`0`/`1`, the convention of the `supports-hyperlinks` ecosystem) overrides
 * everything; otherwise it takes a TTY and an allowlisted terminal — an
 * unknown one gets the markdown line, whose URL is at least visible. Inside
 * tmux/screen the outer terminal is unknown, so no hyperlink.
 */
export const supportsHyperlinks = (io: HyperlinkIO = { env: process.env, isTTY: Boolean(process.stdout.isTTY) }): boolean => {
  const { env } = io;
  const force = env["FORCE_HYPERLINK"];
  if (force !== undefined && force !== "") return force !== "0" && force.toLowerCase() !== "false";
  if (!io.isTTY || env["TERM"] === "dumb") return false;
  if (env["TMUX"] !== undefined || (env["TERM"] ?? "").startsWith("screen")) return false;
  if (["iTerm.app", "WezTerm", "vscode", "ghostty", "Hyper", "Tabby", "rio"].includes(env["TERM_PROGRAM"] ?? "")) return true;
  if (/^xterm-(kitty|ghostty)$|^(alacritty|foot|contour)/.test(env["TERM"] ?? "")) return true;
  if (env["KITTY_WINDOW_ID"] !== undefined || env["WT_SESSION"] !== undefined || env["KONSOLE_VERSION"] !== undefined || env["DOMTERM"] !== undefined) return true;
  return Number.parseInt(env["VTE_VERSION"] ?? "", 10) >= 5000;
};

/**
 * The handoff line that ends `tk finish` (spec R75–R77). Default — pipes, agents'
 * shells, unknown terminals — is the markdown line, the one an agent relays
 * unchanged and a markdown renderer turns into a link. On a terminal that
 * renders OSC 8 the same text is a real hyperlink instead: the visible text is
 * `done, tasks to review → tk review <ids>` and the command itself is clickable.
 */
export const formatHandoff = (handoff: Handoff, io?: HyperlinkIO): string =>
  supportsHyperlinks(io) ? `${HANDOFF_LEAD}\u001b]8;;${handoff.web}\u001b\\${handoff.command}\u001b]8;;\u001b\\` : handoff.markdown;

/** `tk changes <id>`: the stat card (or a dim note when nothing is recorded), plus the recorded PR line when present — no hint (read-only, not a handoff). */
export const formatChanges = (view: ChangesView | null, pr: PrRecord | null = null): string =>
  (view === null ? dim("no changes recorded") : statCardLine(view)) + (pr === null ? "" : `\n${prLine(pr)}`);

/**
 * `tk pr …` (PR-01): create/adopt/refresh → `✓ PR #<n> <state> for <id> — <url>` (`(already open)` when not newly
 * created); sync → `✓ PR #<n> synced for <id> — <state>`; merge → `✓ PR #<n> merged for <id> — next: tk close <id>`;
 * close → `✓ PR #<n> closed for <id> (branch kept)`; show → the local mirror line or the create hint.
 */
export const formatPr = (op: "create" | "adopt" | "refresh" | "sync" | "close" | "merge" | "show", id: string, pr: PrRecord | null): string => {
  if (pr === null) return dim(`no PR — run tk pr create ${id}`);
  if (op === "show") return prLine(pr);
  if (op === "merge") return green(`✓ PR #${pr.number} ${pr.state} for ${id}`) + ` — next: ${cyan(`tk close ${id}`)}`;
  if (op === "close") return green(`✓ PR #${pr.number} ${pr.state} for ${id}`) + dim(" (branch kept)");
  if (op === "sync") return green(`✓ PR #${pr.number} synced for ${id}`) + ` — ${pr.state}`;
  return green(`✓ PR #${pr.number} ${pr.state} for ${id}`) + ` — ${pr.url}` + (op === "create" ? "" : dim(" (already open)"));
};

/** bd-style mutation confirmations. */
export const confirmation = (verb: string, issue: Issue, extra = ""): string =>
  green(`✓ ${verb} `) + cyan(issue.id) + ` — ${issue.title}${extra}`;

export function formatHistory(entries: readonly Record<string, unknown>[], id: string): string {
  if (entries.length === 0) return dim(`No history for ${id}`);
  const lines = entries.map((entry) => {
    const at = String(entry["at"]).slice(0, 19).replace("T", " ");
    return `${dim(String(entry["id"]).slice(0, 8))} ${dim(at)}\n  ${dim("Action:")} ${yellow(String(entry["action"]))}  ${dim("Actor:")} ${entry["actor"]}`;
  });
  return [`📜 ${bold(`History for ${cyan(id)}`)} ${dim(`(${entries.length} entries)`)}`, ...lines].join("\n\n");
}

export function formatCount(count: { readonly total: number; readonly by_status: Record<string, number>; readonly by_type: Record<string, number> }): string {
  const rows = (entries: Record<string, number>): string[] => Object.entries(entries).map(([key, value]) => field(`${key}:`, String(value)));
  return [`📊 ${bold("Issue Counts")}`, "", field("Total:", String(count.total)), "", bold("By status:"), ...rows(count.by_status), "", bold("By type:"), ...rows(count.by_type)].join("\n");
}

export function formatStatus(counts: Record<string, number>): string {
  const lines = Object.entries(counts).map(([status, count]) => `${statusColored(status)} ${field(`${status}:`, String(count))}`);
  return [`📊 ${bold("Issue Database Status")}`, "", ...lines].join("\n");
}

export function formatStats(stats: { readonly total: number; readonly open: number; readonly in_progress: number; readonly ready_to_review: number; readonly approved: number; readonly rejected: number; readonly blocked: number; readonly closed: number; readonly deferred: number; readonly archived: number; readonly ready: number }): string {
  const row = (name: string, value: number): string => `  ${name.padEnd(22)}${value}`;
  return ["", `📊 ${bold("Issue Database Status")}`, "", bold("Summary:"), row("Total Issues:", stats.total), row("Open:", stats.open), row("In Progress:", stats.in_progress), row("Ready to Review:", stats.ready_to_review), row("Approved:", stats.approved), row("Rejected:", stats.rejected), row("Blocked:", stats.blocked), row("Closed:", stats.closed), row("Deferred:", stats.deferred), dim(row("Archived:", stats.archived)), green(row("Ready to Work:", stats.ready)), "", dim("For more details, use 'tk list' to see individual issues.")].join("\n");
}

/** Human view of `tk sprint list`: active focus first, then the archive of completed sprints. */
export function formatSprintList(sprints: readonly { readonly id: string; readonly name: string; readonly status: string; readonly completedAt: Date | null }[]): string {
  if (sprints.length === 0) return dim("No sprints. Start one: tk sprint start <name>");
  const active = sprints.filter((sprint) => sprint.status === "active");
  const rest = sprints.filter((sprint) => sprint.status !== "active");
  const line = (sprint: { readonly id: string; readonly name: string; readonly status: string; readonly completedAt: Date | null }): string => `  ${sprint.status === "active" ? green("▸") : dim("·")} ${cyan(sprint.id)} ${sprint.name}${sprint.completedAt === null ? "" : dim(`  (completed ${datetime(sprint.completedAt)})`)}`;
  return [bold("Sprints:"), ...active.map(line), ...(rest.length === 0 ? [] : ["", dim("Completed:"), ...rest.map(line)]), "", dim(`Scope lists: tk list --sprint active | backlog | <slug>`)].join("\n");
}

/** Human view of `tk agent list`: online presence first, then the rest. */
export function formatAgentList(agents: readonly Agent[]): string {
  if (agents.length === 0) return dim("No agents. Register one: tk agent create <name>");
  const line = (agent: Agent): string => `  ${agent.status === "online" ? green("●") : dim("○")} ${cyan(agent.id)} ${agent.name}  ${dim(`[${agent.access}${agent.mode === "autopilot" ? ", autopilot" : ""}${agent.runtime === null ? "" : `, ${agent.runtime}`}]`)}  ${dim(`owner ${agent.owner ?? "-"} · updated ${datetime(agent.updatedAt)}`)}`;
  const online = agents.filter((agent) => agent.status === "online");
  const rest = agents.filter((agent) => agent.status !== "online");
  return [bold("Agents:"), ...online.map(line), ...(rest.length === 0 ? [] : ["", dim("Offline:"), ...rest.map(line)])].join("\n");
}

/** Human view of `tk agent show`: identity, access, and exec-time fields. */
export function formatAgentShow(agent: Agent): string {
  const head = `${agent.status === "online" ? green("●") : dim("○")} ${cyan(agent.id)} · ${bold(agent.name)}   [${agent.access} · ${agent.mode}]`;
  const meta = [agent.owner === null ? "" : `owner ${agent.owner}`, agent.runtime === null ? "" : `runtime ${agent.runtime}`, agent.archivedAt === null ? "" : `archived ${datetime(agent.archivedAt)}`, `updated ${datetime(agent.updatedAt)}`].filter(Boolean).join(" · ");
  const skills = agent.skills.length === 0 ? dim("(none)") : agent.skills.join(", ");
  const env = Object.entries(agent.env).length === 0 ? dim("(none)") : Object.entries(agent.env).map(([key, value]) => `${key}=${value}`).join(", ");
  return [head, dim(meta), agent.description, "", `${bold("Instructions")}: ${agent.instructions || dim("(none)")}`, `${bold("Skills")}: ${skills}`, `${bold("Env")}: ${env}`].join("\n");
}

/** Human view of `tk runs`: one line per run, newest first. */
export function formatRunList(runs: readonly Run[]): string {
  if (runs.length === 0) return dim("No runs.");
  const line = (run: Run): string => `  ${isActiveRunState(run.state) ? green("▸") : dim("·")} ${cyan(run.id)}  ${run.state}  ${dim(`trigger ${run.trigger} · agent ${run.agentId ?? "-"} · updated ${datetime(run.updatedAt)}`)}`;
  return [bold("Runs:"), ...runs.map(line)].join("\n");
}

/** Human view of `tk run show`: state, usage, and the message log. */
export function formatRunShow(run: Run): string {
  const head = `${isActiveRunState(run.state) ? green("●") : dim("○")} ${cyan(run.id)} · ${run.state}   [${run.trigger} · agent ${run.agentId ?? "-"}]`;
  const meta = [`issue ${run.issueId}`, run.startedAt === null ? "" : `started ${datetime(run.startedAt)}`, run.closedAt === null ? "" : `closed ${datetime(run.closedAt)}`, `updated ${datetime(run.updatedAt)}`].filter(Boolean).join(" · ");
  const usage = run.usage.tokens === null && run.usage.cost === null ? dim("no usage reported") : `tokens ${run.usage.tokens ?? "-"} · cost ${run.usage.cost ?? "-"}`;
  const messages = run.messages.length === 0 ? dim("(no messages)") : run.messages.map((message) => `${green(`[${message.kind}]`)} ${dim(`at ${datetime(message.at)}`)}\n${indent(message.text.trimEnd())}`).join("\n\n");
  return [head, dim(meta), usage, "", messages].join("\n");
}

const isActiveRunState = (state: string): boolean => state === "queued" || state === "running";

/** Coarse duration ("3s", "2m", "5h", "6d") for uptime and age displays. */
export function duration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

/** Coarse relative age ("3s", "2m", "5h", "6d") for heartbeat displays. */
function relAge(iso: string): string {
  return duration((Date.now() - new Date(iso).getTime()) / 1000);
}

/** Human view of `tk runtime list`: one line per registered watcher or web server. */
export function formatRuntimeList(rows: readonly RuntimeRow[]): string {
  if (rows.length === 0) return dim("No live runtimes.");
  const line = (row: RuntimeRow): string => row.kind === "web"
    ? `  ${green("●")} ${cyan(row.id)}  web  ${bold(row.workspace)}  ${dim(`pid ${row.pid} · up ${relAge(row.startedAt)} · ${row.url}`)}`
    : `  ${green("●")} ${cyan(row.id)}  watch  ${row.label === null || row.label === "" ? dim("(no label)") : bold(row.label)}  ${dim(`pid ${row.pid} · up ${relAge(row.startedAt)} · heartbeat ${relAge(row.heartbeatAt)} · ${row.subscriptions.length === 0 ? "all" : row.subscriptions.join(", ")}`)}`;
  return [bold("Runtimes:"), ...rows.map(line)].join("\n");
}

/** Human view of `tk runtime activity`: newest-last trail of watcher events. */
export function formatRuntimeActivity(rows: readonly ActivityRow[]): string {
  if (rows.length === 0) return dim("No activity.");
  const line = (row: ActivityRow): string => `  ${dim(row.at)}  ${cyan(row.runtimeId.slice(0, 8))}  ${row.kind}${row.detail === "" ? "" : ` — ${row.detail}`}`;
  return [bold(`Activity (last ${rows.length}):`), ...rows.map(line)].join("\n");
}

/** Human view of `tk lease list`: one line per active hold, soonest expiry first. */
export function formatLeaseList(rows: readonly LeaseRow[]): string {
  if (rows.length === 0) return dim("No active leases.");
  const remaining = (expiresAt: string): string => duration(Math.max(0, (new Date(expiresAt).getTime() - Date.now()) / 1000));
  const sorted = [...rows].sort((first, second) => first.expiresAt.localeCompare(second.expiresAt));
  const line = (lease: LeaseRow): string => {
    const details = [lease.purpose !== "-" ? lease.purpose : null, lease.issue].filter((part): part is string => part !== null);
    const suffix = details.length > 0 ? dim(` (${details.join(", ")})`) : "";
    return `  ${green("●")} ${cyan(lease.name)}  ${bold(lease.holder)}  ${dim(`${remaining(lease.expiresAt)} left`)}${suffix}`;
  };
  return [bold("Leases:"), ...sorted.map(line)].join("\n");
}

/** Human view of `tk inbox`: unread first, then read, then archived. */
export function formatInbox(entries: readonly InboxEntry[]): string {
  if (entries.length === 0) return dim("Inbox empty.");
  const line = (entry: InboxEntry): string => `  ${entry.unread ? green("●") : dim("○")} ${cyan(entry.runId)}  ${entry.state}  ${dim(`${entry.trigger} · issue ${entry.issueId} · agent ${entry.agentId ?? "-"} · updated ${datetime(new Date(entry.lastUpdatedAt))}${entry.archived ? " · archived" : ""}`)}`;
  return [bold("Inbox:"), ...entries.map(line)].join("\n");
}

export function formatTypes(used: readonly string[]): string {
  const core: ReadonlyArray<readonly [string, string]> = [["task", "General work item (default)"], ["bug", "Bug report or defect"], ["feature", "New feature or enhancement"], ["chore", "Maintenance or housekeeping"], ["epic", "Large body of work spanning multiple issues"]];
  const rows = core.map(([type, description]) => `  ${(TYPE_COLOR[type] ?? blue)(type.padEnd(12))} ${dim(description)}`);
  const custom = used.filter((type) => !core.some(([name]) => name === type));
  return [bold("Core work types (built-in):"), ...rows, "", custom.length === 0 ? dim("No custom types in use.") : bold("In use (custom):"), ...custom.map((type) => `  ${typeBadge(type)}`)].join("\n");
}

export function formatStatuses(used: readonly string[]): string {
  const core: ReadonlyArray<readonly [string, string, string]> = [["open", "active", "Available to work (default)"], ["in_progress", "wip", "Actively being worked on"], ["ready-to-review", "wip", "Work committed, awaiting review"], ["approved", "done", "Review passed; ready to close or merge"], ["rejected", "wip", "Review failed; needs rework"], ["blocked", "wip", "Blocked by a dependency"], ["deferred", "frozen", "Deliberately put on ice for later"], ["archived", "frozen", "Iceboxed: hidden from default views, kept for reference"], ["closed", "done", "Completed"]];
  const rows = core.map(([status, category, description]) => `  ${statusColored(status!)} ${status!.padEnd(12)} ${dim(`[${(category ?? "").padEnd(6)}]`)} ${dim(description ?? "")}`);
  const custom = used.filter((status) => !core.some(([name]) => name === status));
  return [bold("Built-in statuses:"), ...rows, ...(custom.length === 0 ? [] : ["", bold("In use (custom):"), ...custom.map((status) => `  ${statusColored(status)} ${status}`)])].join("\n");
}

export function formatDepList(entries: readonly Record<string, unknown>[], id: string, direction: string): string {
  if (entries.length === 0) return dim(`${id} has no dependencies${direction === "up" ? " or dependents" : ""}`);
  const lines = entries.map((entry) => `${statusColored(String(entry["status"]))} ${cyan(String(entry["id"]))}: ${entry["title"]}  ${dim(String(entry["dependency_type"]))} ${typeBadge(String(entry["issue_type"]))}`);
  return [`${bold(direction === "up" ? "Dependents of" : "Dependencies of")} ${cyan(id)} ${dim(`(${entries.length})`)}:`, "", ...lines].join("\n");
}

export function formatSearch(issues: readonly Issue[], text: string, webBase?: string, workspace?: string): string {
  if (issues.length === 0) return `No issues found matching '${text}'`;
  return [`${bold(`${issues.length} issues matching '${text}':`)}`, "", ...issues.map((issue) => `${statusColored(issue.status)} ${cyan(issue.id)} ${priorityBadge(issue.priority)} ${issue.title}`), ...doorsFooter(webBase, workspace)].join("\n");
}

export function formatMigration(report: Record<string, unknown>): string {
  const dry = report["dry_run"] === true;
  const lines = [
    `${dry ? yellow("Dry run") : green("✓ Migration")} — source: ${String(report["source"])} (${String(report["source_path"])})`,
    field("Read:", String(report["read"])),
    field("Imported:", String(report["imported"])),
    field("Skipped:", String((report["skipped"] as readonly unknown[]).length)),
    field("Overwritten:", String((report["overwritten"] as readonly unknown[]).length)),
  ];
  if (typeof report["prefix"] === "string") lines.push(field("Prefix:", report["prefix"]));
  const carried = (report["carried"] as readonly unknown[]).length;
  if (carried > 0) lines.push(field("Carried:", `${carried} non-issue records`));
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* Markdown formatters — `--markdown` output for humans and agents.    */
/* Lists render as `##` sections separated by `---` rules.             */
/* ------------------------------------------------------------------ */

const mdCell = (text: string): string => text.replace(/\|/g, "\\|").replace(/\n/g, " ");
const mdDate = (value: string | null | undefined): string => (value ? value.slice(0, 10) : "");

/** One attachment in markdown: blob entries show `name (id)`, path entries the path. */
const markdownAttachment = (attachment: Readonly<Record<string, unknown>>): string =>
  "kind" in attachment ? `\`${String(attachment["name"])} (${String(attachment["id"])})\`` : `\`${String(attachment["path"])}\``;

/** One wire issue as a `## <id> — <title>` section; `verbose` adds long-form fields. */
function markdownIssue(record: Readonly<Record<string, unknown>>, verbose: boolean): string[] {
  const status = String(record["status"] ?? "open");
  const icon = status === "closed" ? "✅" : status === "in_progress" ? "🔄" : status === "blocked" ? "⛔" : status === "deferred" ? "💤" : status === "approved" ? "👍" : status === "rejected" ? "👎" : status === "ready-to-review" ? "👀" : "○";
  const heading = `## ${record["id"]} — ${record["title"]} ${icon}`;
  const fields: string[] = [`**Status:** ${status} · **Priority:** P${String(record["priority"] ?? 2)} · **Type:** ${String(record["issue_type"] ?? "task")}`];
  if (record["description"] !== null && record["description"] !== undefined && String(record["description"]) !== "") fields.push(String(record["description"]).trimEnd());
  const extras: string[] = [];
  if (record["assignee"] !== null && record["assignee"] !== undefined) extras.push(`Assignee: ${record["assignee"]}`);
  if (record["owner"] !== null && record["owner"] !== undefined) extras.push(`Owner: ${record["owner"]}`);
  if (Array.isArray(record["labels"]) && record["labels"].length > 0) extras.push(`Labels: ${(record["labels"] as readonly unknown[]).map((label) => `#${String(label)}`).join(" ")}`);
  if (record["branch"] !== null && record["branch"] !== undefined) extras.push(`Branch: \`${String(record["branch"])}\``);
  if (Array.isArray(record["attachments"]) && record["attachments"].length > 0) extras.push(`Attachments: ${(record["attachments"] as readonly Readonly<Record<string, unknown>>[]).map(markdownAttachment).join(", ")}`);
  if (record["parent"] !== null && record["parent"] !== undefined) extras.push(`Parent: ${record["parent"]}`);
  if (record["due_at"] !== null && record["due_at"] !== undefined) extras.push(`Due: ${mdDate(record["due_at"] as string)}`);
  if (Array.isArray(record["dependencies"]) && record["dependencies"].length > 0) extras.push(`Depends on: ${(record["dependencies"] as readonly Readonly<Record<string, unknown>>[]).map((edge) => `\`${String(edge["depends_on_id"])}\` (${String(edge["type"])})`).join(", ")}`);
  if (extras.length > 0) fields.push(extras.join(" · "));
  if (verbose) {
    if (record["notes"] !== null && record["notes"] !== undefined && String(record["notes"]) !== "") fields.push(`**Notes:**\n\n${String(record["notes"]).trimEnd()}`);
    if (record["design"] !== null && record["design"] !== undefined && String(record["design"]) !== "") fields.push(`**Design:**\n\n${String(record["design"]).trimEnd()}`);
    if (record["acceptance_criteria"] !== null && record["acceptance_criteria"] !== undefined && String(record["acceptance_criteria"]) !== "") fields.push(`**Acceptance criteria:**\n\n${String(record["acceptance_criteria"]).trimEnd()}`);
    fields.push(`Created ${mdDate(record["created_at"] as string)} · Updated ${mdDate(record["updated_at"] as string)}`);
  }
  if (Array.isArray(record["comments"]) && record["comments"].length > 0) {
    const comments = (record["comments"] as readonly Readonly<Record<string, unknown>>[]).map((comment) => `- **${String(comment["author"])}** (${mdDate(comment["created_at"] as string)}): ${mdCell(String(comment["text"] ?? ""))}`);
    fields.push(`**Comments (${comments.length}):**\n\n${comments.join("\n")}`);
  }
  return [heading, "", ...fields];
}

/** Key/value records (history, counts, reports) as a markdown table. */
function markdownTable(records: readonly Readonly<Record<string, unknown>>[]): string[] {
  const keys = [...new Set(records.flatMap((record) => Object.keys(record)))];
  if (keys.length === 0) return [];
  const cells = (record: Readonly<Record<string, unknown>>): string => keys.map((key) => mdCell(String(record[key] ?? ""))).join(" | ");
  return [`| ${keys.map(mdCell).join(" | ")} |`, `| ${keys.map(() => "---").join(" | ")} |`, ...records.map((record) => `| ${cells(record)} |`)];
}

/** Generic scalar array (ids, types, statuses) as a bullet list. */
function markdownBullets(values: readonly unknown[]): string[] {
  return values.map((value) => (typeof value === "object" && value !== null ? markdownAny(value, false).trimStart() : `- ${String(value)}`));
}

/** Recursive renderer for any command value; dispatches on shape. */
function markdownAny(value: unknown, verbose: boolean): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const items = value as readonly unknown[];
    if (items.length === 0) return "*(empty)*";
    if (items.every((item) => typeof item === "object" && item !== null && "id" in item && "title" in item)) return items.map((item) => markdownIssue(item as Readonly<Record<string, unknown>>, verbose).join("\n")).join("\n\n---\n\n");
    if (items.every((item) => typeof item === "object" && item !== null && !Array.isArray(item))) {
      const records = items as readonly Readonly<Record<string, unknown>>[];
      // Comment records (`tk comments <id>`) read better as bullets than tables.
      if (records.every((record) => typeof record["author"] === "string" && typeof record["text"] === "string")) {
        return records.map((record) => `- **${String(record["author"])}** (${mdDate(record["created_at"] as string)}): ${mdCell(String(record["text"]))}`).join("\n");
      }
      const table = markdownTable(records);
      if (table.length > 0) return table.join("\n");
      return "*(empty)*";
    }
    return markdownBullets(items).join("\n");
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Readonly<Record<string, unknown>>;
    // A lone issue record nested under a key (`epic`) renders as a section, no prefix heading.
    if (typeof record["id"] === "string" && typeof record["title"] === "string" && typeof record["status"] === "string") return markdownIssue(record, verbose).join("\n");
    const lines: string[] = [];
    for (const [key, nested] of Object.entries(record)) {
      const label = key.replace(/_/g, " ");
      if (nested === null || nested === "" || key === "schema_version" || key === "_type") continue;
      if (Array.isArray(nested) && nested.length > 0 && nested.every((item) => typeof item === "object" && item !== null && "id" in item && "title" in item)) {
        lines.push(`### ${label}`, "", markdownAny(nested, verbose));
      } else if (typeof nested === "object" && nested !== null) {
        lines.push(`### ${label}`, "", markdownAny(nested, verbose));
      } else lines.push(`- **${label}:** ${mdCell(String(nested))}`);
    }
    return lines.length === 0 ? "*(empty)*" : lines.join("\n");
  }
  return String(value);
}

/** `--markdown` entrypoint: renders the same wire value `--json` would print. */
export function formatMarkdown(value: unknown, verbose: boolean): string {
  const body = markdownAny(value, verbose);
  return `${body}\n`;
}

/* ---------------- New bd-parity views ---------------- */

export function formatStale(issues: readonly Issue[], days: number, webBase?: string, workspace?: string): string {
  if (issues.length === 0) return green(`No issues stale for ${days}+ days`);
  return [`🕰️  ${bold(`Stale issues (${issues.length})`)} — no updates in ${days}+ days`, "", ...issues.map((issue) => `${statusColored(issue.status)} ${priorityBadge(issue.priority)} ${cyan(issue.id)}: ${issue.title}  ${dim(`(updated ${date(issue.updatedAt)})`)}`), ...doorsFooter(webBase, workspace)].join("\n");
}

export function formatDuplicates(clusters: ReadonlyArray<readonly [Issue, Issue, number]>): string {
  if (clusters.length === 0) return green("No potential duplicates found");
  const lines = clusters.flatMap(([a, b, score]) => [
    `${yellow("≈")} ${cyan(a.id)} ↔ ${cyan(b.id)}  ${dim(`similarity ${(score * 100).toFixed(0)}%`)}`,
    `  ${statusColored(a.status)} ${a.title}`,
    `  ${statusColored(b.status)} ${b.title}`,
  ]);
  return [`🔁 ${bold(`Potential duplicates (${clusters.length} pairs)`)}`, "", ...lines, "", dim("Close or merge with: tk close <loser> --reason 'duplicate of <winner>'")].join("\n");
}

export function formatOrphans(issues: readonly Issue[]): string {
  if (issues.length === 0) return green("No orphaned issues 🎉");
  return [`🏝️  ${bold(`Orphaned issues (${issues.length})`)} — open, unassigned, no labels, no dependencies`, "", ...issues.map((issue) => `${statusColored(issue.status)} ${priorityBadge(issue.priority)} ${cyan(issue.id)}: ${issue.title}  ${dim(`(created ${date(issue.createdAt)})`)}`)].join("\n");
}

/** JSON-safe nested tree node used by `tk tree --json`. */
export function treeNodeWire(node: TreeNode): Record<string, unknown> {
  return {
    ...issueWire(node.issue),
    via: node.via,
    ...(node.duplicateOf === null ? {} : { duplicate_of: node.duplicateOf }),
    blocked_by: [...node.blockedBy],
    ...(node.progress === null ? {} : { progress: node.progress }),
    hidden_children: node.hiddenChildren,
    children: node.children.map(treeNodeWire),
  };
}

/** Hierarchical board: parent links use normal branches; blocker fan-out uses ▸. */
export function formatTree(tree: IssueTree): string {
  if (tree.visible === 0) return dim(tree.hidden === 0 ? "No issues" : `No issues (${tree.hidden} closed hidden)`);
  const lines: string[] = [];
  const walk = (node: TreeNode, prefix: string, root: boolean, last: boolean): void => {
    const issue = node.issue;
    const connector = root ? "" : `${last ? "└" : "├"}─${node.via === "blocks" ? "▸" : "─"} `;
    const type = issue.type === "task" ? "" : ` ${typeBadge(issue.type)}`;
    const labels = issue.labels.length === 0 ? "" : dim(`  ${issue.labels.map((label) => `#${label}`).join(" ")}`);
    const progress = node.progress === null ? "" : dim(`  ${node.progress.closed}/${node.progress.total} closed`);
    const blocked = node.blockedBy.length === 0 ? "" : dim(`  ← ${node.blockedBy.join(", ")}`);
    const hidden = node.hiddenChildren === 0 ? "" : dim(`  (+${node.hiddenChildren})`);
    const duplicate = node.duplicateOf === null ? "" : dim("  ↩ shown above");
    lines.push(prefix + connector + `${statusColored(issue.status)} ${cyan(issue.id)} ${priorityBadge(issue.priority)}${type} ${issue.title}${labels}${progress}${blocked}${hidden}${duplicate}`);
    const childPrefix = root ? "" : prefix + (last ? "    " : "│   ");
    node.children.forEach((child, index) => walk(child, childPrefix, false, index === node.children.length - 1));
  };
  tree.roots.forEach((root, index) => walk(root, "", true, index === tree.roots.length - 1));
  const hidden = tree.hidden === 0 ? "" : ` (${tree.hidden} closed hidden)`;
  return [...lines, "", RULE, dim(`${tree.visible} issue(s)${hidden}`), dim("▸ dependency fan-out   ← blocked by   (+n) truncated   ↩ shown above"), "", LEGEND].join("\n");
}

/** ASCII dependency tree, bd-graph style: blocker → dependent, colored by status. */
export function formatGraph(all: readonly Issue[], rootId?: string): string {
  /** Roots: no parent and not blocked-by/blocking anything. Children nest under parent/blocker. */
  const hasIncoming = new Set(all.flatMap((issue) => issue.dependencies.filter((edge) => edge.type === "blocks").map((edge) => edge.target as string)));
  const roots = rootId === undefined
    ? all.filter((issue) => issue.parentId === null && !hasIncoming.has(issue.id) && !issue.dependencies.some((edge) => edge.type === "blocks"))
    : all.filter((issue) => issue.id === rootId);
  if (roots.length === 0) return rootId === undefined ? dim("No issues") : `issue not found: ${rootId}`;
  const lines: string[] = [bold("Dependency graph"), ""];
  const seen = new Set<string>();
  const node = (issue: Issue): string => `${statusColored(issue.status)} ${cyan(issue.id)}: ${issue.title}`;
  const walk = (issue: Issue, prefix: string, isRoot: boolean, last: boolean): void => {
    lines.push(prefix + (isRoot ? "" : last ? "└── " : "├── ") + node(issue));
    if (seen.has(issue.id)) { lines[lines.length - 1] += dim(" (↩ cycle)"); return; }
    seen.add(issue.id);
    const kids: Issue[] = [
      ...all.filter((candidate) => candidate.parentId === issue.id),
      ...all.filter((candidate) => candidate.dependencies.some((edge) => edge.type === "blocks" && edge.target === issue.id)),
    ].filter((kid, index, list) => list.findIndex((other) => other.id === kid.id) === index);
    const childPrefix = isRoot ? "" : prefix + (last ? "    " : "│   ");
    kids.forEach((kid, index) => walk(kid, childPrefix, false, index === kids.length - 1));
  };
  roots.forEach((root) => walk(root, "", true, true));
  return [...lines, LEGEND].join("\n");
}

export function formatEpic(view: { readonly epic: Issue; readonly children: readonly Issue[]; readonly done: number; readonly eligible: boolean }): string {
  const { epic, children, done, eligible } = view;
  const pct = children.length === 0 ? 0 : Math.round((done / children.length) * 100);
  const bar = `${green("█".repeat(Math.round(pct / 10)))}${dim("░".repeat(10 - Math.round(pct / 10)))}`;
  const lines = [
    `${statusColored(epic.status)} ${cyan(epic.id)} · ${bold(epic.title)}   ${typeBadge("epic")} ${priorityBadge(epic.priority)}`,
    `  ${bar} ${pct}%  ${dim(`(${done}/${children.length} closed)`)}` + (eligible ? green("  ✓ eligible to close") : ""),
  ];
  if (children.length > 0) lines.push("", ...children.map((child) => `  ${statusColored(child.status)} ${priorityBadge(child.priority)} ${cyan(child.id)}: ${child.title}`));
  return lines.join("\n");
}

export function formatWhere(info: Record<string, unknown>): string {
  return [field("Workspace:", String(info["workspace"])), field("Data dir:", String(info["path"])), field("Backend:", String(info["backend"])), field("Database:", String(info["database"])), field("Prefix:", String(info["prefix"])), field("Schema:", String(info["schema_version"]))].join("\n");
}

export function formatDoctor(report: Record<string, unknown>): string {
  return [green("✓ Healthy"), "", field("Backend:", String(report["backend"])), field("Database:", String(report["database"])), field("Schema:", String(report["schema_version"])), field("Issues:", String(report["issues"]))].join("\n");
}

const worktreeStateIcon = (state: string): string => state === "shared" ? green("●") : state === "redirect" ? cyan("↪") : dim("○");
const worktreeStateLabel = (state: string): string => state === "shared" ? "shared" : state === "redirect" ? "redirect" : "none";

export interface WorktreeRow { readonly name: string; readonly path: string; readonly branch: string | null; readonly tasks: string }
/** `tk worktree list`: one row per git worktree, with tasks-workspace state. */
export function formatWorktreeList(rows: readonly WorktreeRow[]): string {
  if (rows.length === 0) return dim("No worktrees.");
  const nameWidth = Math.max(4, ...rows.map((row) => row.name.length));
  const lines = rows.map((row) => `${worktreeStateIcon(row.tasks)} ${row.name.padEnd(nameWidth)}  ${dim(row.path)}${row.branch === null ? "" : dim(`  [${row.branch}]`)}  ${dim(`(${worktreeStateLabel(row.tasks)})`)}`);
  return [bold(`Worktrees (${rows.length})`), "", ...lines].join("\n");
}

export interface WorktreeInfo { readonly path: string; readonly branch: string | null; readonly tasks: string; readonly tasks_dir: string | null; readonly main_worktree: string }
/** `tk worktree info`: current worktree's tasks-workspace state. */
export function formatWorktreeInfo(info: WorktreeInfo): string {
  const lines = [field("Path:", info.path), field("Branch:", info.branch ?? dim("(detached)")), field("Tasks:", `${worktreeStateIcon(info.tasks)} ${worktreeStateLabel(info.tasks)}`)];
  if (info.tasks_dir !== null) lines.push(field("Tasks dir:", info.tasks_dir));
  if (info.tasks === "redirect") lines.push(field("Main:", info.main_worktree));
  return lines.join("\n");
}

/** `bd lint`: missing recommended markdown sections per issue type. */
export const LINT_SECTIONS: Readonly<Record<string, readonly string[]>> = {
  bug: ["Steps to Reproduce", "Acceptance Criteria"],
  task: ["Acceptance Criteria"],
  feature: ["Acceptance Criteria"],
  epic: ["Success Criteria"],
  chore: [],
};
export function formatLint(results: ReadonlyArray<{ readonly issue: Issue; readonly missing: readonly string[] }>): string {
  if (results.length === 0) return green("✓ No missing sections");
  const lines = results.map(({ issue, missing }) => [
    `${statusColored(issue.status)} ${cyan(issue.id)} ${typeBadge(issue.type)} ${issue.title}`,
    ...missing.map((section) => dim(`  missing: ## ${section}`)),
  ].join("\n"));
  return [bold(`Lint (${results.length} issue(s) with missing sections)`), "", ...lines].join("\n");
}

/** `bd todo`: task-type issues shown as a checklist. */
export function formatTodo(issues: readonly Issue[]): string {
  if (issues.length === 0) return dim("No TODOs");
  const lines = issues.map((issue) => `${issue.status === "closed" ? green("[x]") : dim("[ ]")} ${cyan(issue.id)} ${priorityBadge(issue.priority)} ${issue.title}`);
  return [bold("TODOs"), "", ...lines].join("\n");
}

/** `bd backup`: filesystem copy of the database file. */
export function formatBackup(info: { readonly path: string; readonly bytes: number }): string {
  return `${green("✓ Backed up")} ${field("To:", cyan(info.path))}\n${field("Size:", `${info.bytes} bytes`)}`;
}

/** `bd rename-prefix`: batch id rewrite summary. */
export function formatRenamePrefix(result: { readonly from: readonly string[]; readonly to: string; readonly renamed: number; readonly dryRun: boolean }): string {
  const verb = result.dryRun ? "Would rename" : "Renamed";
  return `${green(`✓ ${verb} ${result.renamed} issue(s)`)} ${dim(`(${result.from.join(", ")} → ${result.to}*)`)}`;
}

export const VERSION = "0.7.1";
export function formatVersion(): string { return `tk version ${VERSION}`; }

export const QUICKSTART = `${bold("tk quickstart")}

${dim("Capture something without thinking about it:")}
  tk q "fix the thing"

${dim("See what's next:")}
  tk ready

${dim("Work an issue end to end:")}
  tk show <id>
  tk update <id> --status in_progress
  tk comment <id> "progress note"
  tk close <id> --reason "done"

${dim("Track relationships:")}
  tk create "epic title" -t epic
  tk create "subtask" --parent <epic-id>
  tk epic <epic-id>

${dim("Keep the board healthy:")}
  tk stale --days 14
  tk duplicates
  tk orphans
  tk lint

Run ${cyan("tk help")} for the full command reference.
`;

export const PRIME = `# tk workflow context

- Issues live in ${cyan(".tasks/")}; the storage backend (file/sqlite/postgres) is set once in ${cyan(".tasks/config.json")} and every mutating command writes through one transaction.
- Use ${cyan("--json")} for machine-readable output; omit it for colored human output.
- IDs are short random hashes (${cyan("<prefix>-xyz")}), not sequential — never assume ordering.
- Typical loop: ${cyan("tk ready")} → ${cyan("tk work <id>")} (worktree + branch, recorded on the task) → commit there → ${cyan("tk finish <id> --session <sid>")} (hand over to review) → end your turn (with the tk Claude Code plugin, ${cyan("tk plugin install claude")}, review comments, notes to you from ${cyan("tk comment <id> --to-agent")}, approve and reject arrive as your next prompt; pass your real session id, in Claude Code ${cyan('--session "$CLAUDE_CODE_SESSION_ID"')}) — without the plugin ${cyan('tk watch <id> --until "status=approved|rejected"')} blocks for the verdict (${cyan("--drain")} at session start prints what you missed) → ${cyan("tk close <id>")}.
- A decision only the person can make: ${cyan('tk ask <id> --session "$CLAUDE_CODE_SESSION_ID"')} with ${cyan(":::question")} blocks in the body (args or stdin; ${cyan(":::question-multi")}, ${cyan(":::question-text")}; choices ${cyan("- [ ] label — why")}, ${cyan("Recommended:")}, ${cyan("Stopped:")}, ${cyan("Holds up:")}), or ${cyan('tk say <id> --session <sid> "…"')} for a plain message, then end your turn: the person's answer (${cyan("tk answer")}, web, TUI) arrives as your next prompt with the tk Claude Code plugin; without it ${cyan("tk messages <id>")} shows it. The person lists open questions with ${cyan("tk messages [-A]")}.
- Use ${cyan("tk dep add <id> <blocker>")} to record blockers; ${cyan("tk tree")} renders the tree; ${cyan("tk stale")}/${cyan("tk orphans")}/${cyan("tk duplicates")}/${cyan("tk lint")} for hygiene.
- Review rides the record: ${cyan("tk review <id>")} reviews the recorded worktree, branch, and derived diff; reviewer comments land on the task (${cyan("tk comments <id>")} lists them; ${cyan("tk comments resolve <id> <cid>")} once addressed). Never mark done — only \`tk finish <id> --session <sid>\` moves work to ${cyan("ready-to-review")}; the recorded evidence is the proof of work. Finish prints a stat card (commits · +adds −dels · files + changes-view link) — never paste a diff into chat; ${cyan("tk changes <id>")} reprints it. Finish then ends with the handoff line, a markdown link naming every task this session has in ready-to-review — end your message with it, unchanged and outside code blocks, e.g. done, tasks to review → [tk review tk-a1b2 tk-c3d4](http://localhost:21579/tasks/tk-a1b2?review=tk-a1b2,tk-c3d4&ws=/path/to/repo) (${cyan("tk review a b c")} reviews that list as one bundle; ${cyan("tk review")} with no ids = all ready-to-review, provisional). One PR per task: ${cyan("tk pr create <id>")} pushes the branch and opens it via gh (recorded on the task); ${cyan("tk pr sync <id>")} pulls its state — only when asked, never polled; ${cyan("tk pr merge <id>")} / ${cyan("tk pr close <id>")} act on it via gh and keep the branch (${cyan("tk close <id>")} prunes).
- Lifecycle: ${cyan("tk close")} on an approved task first lands its branch on the base (strategy from ${cyan("merge.strategy")}, default rebase; ${cyan("--strategy")} overrides, ${cyan("--no-merge")} skips) and then prunes the worktree and ${cyan("tk/<id>")} branch; a conflict or dirty tree refuses the close and the task stays approved. Never run ${cyan("git merge")}, ${cyan("git rebase")} onto main, or ${cyan("git worktree")} by hand. On a refused close or a branch behind its base run ${cyan("tk sync <id>")} (${cyan("--check")} reports only): it rebases the branch onto the base in the task worktree and re-pins the changeset base; on a conflict resolve the files, ${cyan("git add")}, then ${cyan("git rebase --continue")} (or ${cyan("tk sync <id> --continue")}) or ${cyan("tk sync <id> --abort")} — the one place an agent runs ${cyan("git rebase")}. Closing a task that is not approved is refused while its branch has commits not on the base (${cyan("--force")} overrides), else prunes only when merged and clean (a refusal is a note; the close still succeeds); ${cyan("tk worktree clean")} lists leftovers, ${cyan("--yes")} removes them. A landed task that is reopened (${cyan("tk reopen <id>")}) starts a fresh round: the next ${cyan("tk work <id>")} creates a new ${cyan("tk/<id>")} from the current base with a new pinned base and the earlier round stays on the task as history (${cyan("reopen.mode: refuse")} declines; create a follow-up task). If ${cyan("tk show")}/${cyan("tk finish")}/${cyan("tk close")} warns the branch was merged outside tk close, do not land it again: ${cyan("tk close")} closes it cleanly.
- File references attach to issues: ${cyan("tk attach <id> <path>")} (paths are stored workspace-relative; bare name = repo root). ${cyan("tk attach <id> --evidence <file>...")} ingests bytes instead — the blob lands under ${cyan(".tasks/attachments/")} (mime-sniffed, deduped by name, re-attach replaces), referenced from comments as ${cyan("evidence:<id>")}. ${cyan("tk detach <id> <path|name|id>")} removes either kind (evidence bytes go with it). ${cyan("--plan <path>")} on create/update sets the issue's plan through the same system (replaces prior plan). ${cyan("tk skill")} prints the full agent skill; ${cyan("tk skill status")} lists installed skills and AGENTS.md blocks as current/stale/modified with the refresh command.
- Run ${cyan("tk help")} for the full command list; ${cyan("tk <cmd> -h")} for a single command's flags.
`;

/** `bd human`: the ~15 commands people actually type, no agent noise. */
export const HUMAN_HELP = `${bold("tk — essentials")}

  tk create <title>       Create an issue
  tk list                 List issues
  tk show <id>            Show details
  tk work <id>            Claim + open the task's worktree and branch
  tk review <id>          Review the task's recorded diff
  tk changes <id>         Stat card for the task's changes (commits · +− · files) + changes-view link
  tk pr create <id>       Push the branch and open (or adopt) the task's one PR via gh
  tk pr sync <id>         Pull the PR's state from gh (only when asked; tk pr <id> reads the record)
  tk pr merge <id>        Merge the PR via gh (--merge|--squash|--rebase; branch kept, then tk close)
  tk pr close <id>        Close the PR via gh (branch and worktree kept)
  tk update <id> ...      Change fields
  tk close <id>           Close it (approved: landed first, --no-merge/--strategy; not approved with unmerged commits: refused unless --force)
  tk comment <id> <text>  Leave a note
  tk ready                What's unblocked
  tk blocked              What's stuck
  tk search <text>        Find something
  tk stats                Board overview
  tk tree                 Tree of epics, tasks and dependencies
  tk sprint start <name>  Focus a sprint (list/add/remove/move/close)
  tk archive <id>         Icebox it (tk unarchive <id> restores)

${bold("Agents & runs")}
  tk agent create <name>  Register an agent (list/show/update/copy/archive)
  tk runs                 List agent runs (--issue <id>, --state <s>)
  tk run show <id>        Run detail incl. messages and usage
  tk run cancel <id>      Cancel an active run (rerun/message subcommands)

${bold("Shared resources")}
  tk lease acquire <name> Hold a resource (--purpose, --task, --ttl, --wait)
  tk lease list           Active holds, who holds them, time left
  tk lease renew <name>   Extend your hold by a fresh TTL
  tk lease release <name> Drop your hold

Full list: ${cyan("tk help")}
`;

/** `tk init --help` / `tk help init`: the one command whose flags choose a workspace's storage backend for its whole lifetime. */
export const INIT_HELP = `${bold("tk init")} — initialize a .tasks/ workspace

${dim("Usage:")}
  tk init [--prefix <p>] [--backend file|sqlite|postgres] [--filename <name>] [--url-env <VAR>]

${dim("Flags:")}
  --prefix <p>       ID prefix for new issues (default: tk)
  --backend <name>   Storage backend to write into .tasks/config.json (default: file)
                     one of: ${cyan("file")}, ${cyan("sqlite")}, ${cyan("postgres")}
  --filename <name>  sqlite only — db filename inside .tasks/ (default: tasks.db)
  --url-env <VAR>    postgres only — env var holding the connection string
                     (default: TASKS_DATABASE_URL)

${dim("Backends:")}
  file      One JSON file per issue under .tasks/issues/. Git-friendly, no
            native dependency. Default when --backend is omitted.
  sqlite    Single-file database at .tasks/tasks.db (or --filename).
  postgres  Shared database. The connection string is read from the
            --url-env variable at runtime — never pass a literal URL on the
            command line or store one in .tasks/config.json.

${dim("Examples:")}
  tk init
  tk init --prefix myapp
  tk init --backend sqlite
  tk init --backend sqlite --filename issues.db
  tk init --backend postgres --url-env MYAPP_DATABASE_URL

${dim("Backend selection lives only in .tasks/config.json:")} no other tk
command takes a --backend flag, and none is ever read at runtime. --backend
here is only a convenience for writing storage.backend during init instead of
hand-editing the file. To move an existing workspace's data to a different
backend, use ${cyan("tk switch-backend")} instead of hand-editing storage.backend
(see ${cyan("tk switch-backend --help")}) — editing the config alone only changes
which store future commands read from, it does not move data.
`;

/** `tk switch-backend --help` / `tk help switch-backend`: moves existing data to a new backend and flips storage.backend. */
export const SWITCH_BACKEND_HELP = `${bold("tk switch-backend")} — move workspace data to a different storage backend

${dim("Usage:")}
  tk switch-backend <file|sqlite|postgres> [--filename <name>] [--url-env <VAR>] [--dry-run]

${dim("Flags:")}
  --filename <name>  sqlite target only — db filename inside .tasks/ (default: tasks.db)
  --url-env <VAR>    postgres target only — env var holding the connection string
                     (default: TASKS_DATABASE_URL)
  --dry-run          report what would move without writing anything

${dim("What it does:")}
  1. Reads every issue from the workspace's current backend.
  2. Writes them all into the target backend (same wire format as
     ${cyan("tk export")} / ${cyan("tk import")} — issues, comments, dependencies, history).
  3. Only on success, flips storage.backend in .tasks/config.json so every
     command after this one reads the new backend.

${dim("Safety:")}
  The old backend's data is never deleted. A sqlite file or file/ directory
  left behind by a previous backend stays on disk — remove it yourself once
  you've confirmed the new backend looks right (${cyan("tk doctor")}, ${cyan("tk list")}).
  Switching to the backend already in use, at the same location, is rejected
  with nothing changed.

${dim("Examples:")}
  tk switch-backend sqlite
  tk switch-backend file
  tk switch-backend postgres --url-env MYAPP_DATABASE_URL
  tk switch-backend sqlite --dry-run
`;

/* ------------------------------------------------------------------ */
/* Output dispatch — JSON stays byte-identical, humans get formatting. */
/* ------------------------------------------------------------------ */

export function output(value: unknown, json: boolean): void {
  if (json) { writeAllStdout(JSON.stringify(value) + "\n"); return; }
  if (Array.isArray(value)) { for (const item of value) { const record = item as Record<string, unknown>; writeAllStdout(`${String(record["id"] ?? "")}\t${String(record["status"] ?? "")}\t${String(record["title"] ?? JSON.stringify(item))}\n`); } return; }
  writeAllStdout((typeof value === "string" ? value : JSON.stringify(value, null, 2)) + "\n");
}

/**
 * Synchronous stdout write, bypassing the buffered console path. Bun's
 * buffered stdout can drop the tail beyond ~64 KiB when the process exits
 * with stdout still a pipe (oven-sh/bun#28145, #21516). Bun also marks a
 * piped stdout non-blocking, so a full pipe surfaces as EAGAIN — poll-style
 * retry (1 ms blocking sleep) until the consumer drains.
 */
function writeAllStdout(text: string): void {
  const bytes = Buffer.from(text, "utf8");
  let offset = 0;
  while (offset < bytes.length) {
    try {
      offset += writeSync(1, bytes, offset, bytes.length - offset);
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === "EPIPE") exit(0);
      if (code === "EAGAIN") { sleepSync(1); continue; }
      if (code !== "EINTR") throw cause;
    }
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/* ---------------- All-projects listings (tk list|ready|search|blocked -A) ---------------- */

/** One row of an all-projects listing: the issue plus the qualified id that names it across projects. */
export type ProjectRow = Issue & { readonly qualifiedId: string };

const projectCount = (rows: readonly ProjectRow[]): number => new Set(rows.map((row) => row.qualifiedId.slice(0, row.qualifiedId.indexOf(":")))).size;

/** Rows like `tk list`, each showing its qualified id (`<key>:<id>`) so it pastes into any id-taking command. */
export function formatAllProjects(kind: "list" | "ready" | "search" | "blocked", rows: readonly ProjectRow[], text?: string): string {
  if (rows.length === 0) {
    if (kind === "ready") return `${yellow("No ready issues")} in any project`;
    if (kind === "search") return `No issues found matching '${text ?? ""}' in any project`;
    if (kind === "blocked") return green("No blocked issues in any project");
    return "No issues in any project";
  }
  const lines = rows.map((issue) => {
    const type = issue.type === "task" ? "" : ` ${typeBadge(issue.type)}`;
    const labels = issue.labels.length === 0 ? "" : dim(`  ${issue.labels.map((label) => `#${label}`).join(" ")}`);
    return `${statusColored(kind === "blocked" ? "blocked" : issue.status)} ${cyan(issue.qualifiedId)} ${priorityBadge(issue.priority)}${type} ${issue.title}${labels}`;
  });
  const projects = projectCount(rows);
  const where = `across ${projects} project${projects === 1 ? "" : "s"}`;
  const summary = kind === "ready" ? green(`Ready: ${rows.length} issues with no active blockers ${where}`)
    : kind === "search" ? bold(`${rows.length} issues matching '${text ?? ""}' ${where}`)
    : kind === "blocked" ? bold(red(`Blocked: ${rows.length} issues ${where}`))
    : `Total: ${rows.length} issues ${where}`;
  return [...lines, "", RULE, summary, "", LEGEND].join("\n");
}
