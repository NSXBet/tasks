# Review inventory: legacy page → React port (tasks-rmvi)

Produced 2026-11-21 by a read-only survey of `packages/web/src/app.html` (A), `client/review-island.tsx` (I), `server.ts` (S), `review.ts` (R), `packages/review/src/core/review/{lifecycle,commentStore}.ts`, `app/taskStoreCommentStore.ts`, `core/taskview/model.ts`. Line numbers are as of main 5468b28. The port is "done" when every numbered item below is ticked in the new app, or explicitly decided otherwise by Yuri (see section 6).

## 1. Screens and routes

| URL | Screen | Notes |
|---|---|---|
| `/review` | Redirects to the review page of the selected reviewable task, else the first reviewable one | `switchView("review")` (A:1725-1730) → `navigate(diffUrl(target))`; `history.replaceState` (A:970-974), so `/review` is never the resting URL |
| `/tasks/<id>` | Task view: TASKS column, head, main tabs (Evidence default, Diff, Comments), verdict, doors, rail | `?tab=diff\|comments` (evidence default, not in URL); `?evidence=<ev-id>` picks the image |
| `/tasks/<id>/diff` | Full-page diff review (island mode `diff`) | `?file=<path>` preselects a file |
| `/tasks/<id>/file?path=<p>` | File artifact view: DOC for `.md`/`.markdown`, else CODE | Without `path`/`evidence` falls back to task view (A:1647) |
| `/tasks/<id>/file?evidence=<ev-id>` | Evidence artifact view with its thread panel | |
| `?review=a,b,c` on any route | Review bundle; TASKS column becomes the review queue | Mirrors `parseReviewParam`/`formatReviewParam` in `@tasks/domain` (A:996-997, 1606): trimmed, de-duplicated, blanks dropped, order kept; every in-app URL builder appends it via `withQuery` (A:1002) |
| `?ws=<workspace>` | Server settles workspace first (`workspaceLink`, S:631-640, 1071+) | Same ws stripped in-app; different ws → full `location.assign` (A:1661-1670); never kept in history |
| `?task=<id>` | Task modal over the current view | Pushes a history entry marked `modal` (A:1954-1961) |
| Qualified forms | `/tasks/<key>:<id>[/diff\|file]`, `/p/<key>/tasks/<id>/diff\|file`, `review=<key>:<id>,…` | Rewritten server-side (S:609-617, 976+); must keep resolving |
| `/p/<key>/tasks/<id>` | New-app route; without a build falls back to legacy | S:650-661 |

Reviewable rule (A:925): `metadata.changeset.base && issue.branch`. Page title `tk web · <view>` (A:1720). Conn dot `#conn` gets `stale` while the live stream is down.

## 2. Per-screen checklists

### 2.1 App shell around Review
1. Sidebar toggle (`\`, Ctrl/Cmd+B; `localStorage tk.web.sidebar`; ≤900px drawer closed by default, closed by clicking main) (A:1763-1771).
2. Number keys `1`..`5` switch views; `5` = review (A:2200-2204).
3. Command palette (`:` or Ctrl/Cmd+K, arrows, Enter) (A:2112-2154).
4. Palette rows for a selected issue: `open task`, `review` (reviewable and not ready-to-review), `open diff` (ready-to-review), `start`, `send to review`, `reopen`, `close`, `claim` (A:2118-2124).
5. Search box (`/` focuses) and filter bar (list/board/insights only).
6. `⏻ stop`: two clicks within 4s → `POST /api/stop` → stopped overlay (A:2090-2102).
7. Workspace picker: `GET /api/status`, `POST /api/open {path}`; server broadcasts reload (A:2238-2262, 2324).
8. Toast: 2.6s, red variant for errors (A:1775).
9. `actor` in the sidebar, from `/api/board`.
10. Row door links `❐ task` and `± review` (review dimmed .45 when not reviewable) (A:872-882), on list rows and the task modal.

### 2.2 `/review` and `/tasks/<id>/diff` (full-page diff)
1. Empty states: routed task not reviewable ("no changes to review yet on <id> — it needs a branch and a changeset base (`tk work`)"); no reviewable issues; unknown id falls back to first (A:954-968).
2. Island remounts only when `diff\0<id>\0<file>` changes (A:976); board refresh must not remount.
3. Host props: `issueId`, `actor`, `onError`, `onBack`, `onList`, `onOpenFile`, `initialFile`, `theme`.
4. Loading "loading review…"; error + `retry`; "no branch on <id> — nothing to review"; patch null → crumbs, `branch → base`, `N commits`, "no changes against base" (I:855-882).
5. Breadcrumbs `tasks › <id> › review`, real links, modifier-click new tab (I:541-557).
6. Header chips `branch → base`, `+N −M`, `N commits`, `wt <worktree basename>` (I:1000-1007); patch = worktree vs base when a worktree exists, else `base...branch`.
7. Comments header `COMMENTS · N open · K ✓` or `All resolved` banner (`reviewHeaderLabel`) (I:247-274).
8. `send to agent (N)`: N = open threads; single-flight; `POST /api/review/:id/comments/send {}`; toasts "nothing open to send" / "send failed: …"; `SentPanel` lists cards with `×` clear (I:263-292).
9. File list `Files · N`: status letter, name, `view file` (not for deleted); selecting clears draft; refused with "unsaved edits — save or discard first" while dirty; default first file; `initialFile` kept until payload proves absent (I:718-722, 907-934).
10. File bar with `＋ comment on file` (file-level draft, line 0, shown above the diff).
11. `@pierre/diffs` `FileDiff`, themes `pierre-dark`/`pierre-light` following `<html data-theme>` live via MutationObserver (I:170-180); content-hash cache key so live refresh repaints (I:709-714).
12. Click a diff line → inline composer on that side/line (I:736-739).
13. Thread location chip: `old|new · line N`, `lines A–B`, `file-level`, `evidence:<id>`.
14. Status pills `open`/`sent`/`res`/`dis`; badges `open`, `→ sent`, `✓ resolved`, `✕ dismissed`.
15. Lifecycle: open/sent → `✓ done` (resolved), `✕ remove` (dismissed); resolved/dismissed → `↺ reopen`; `sent` never a target; `POST /api/review/:id/threads/:tid/status`.
16. Display strips `[review <loc>]` prefix; "edited" marker; "you" chip when author = actor.
17. Edit own comment (`edit` button or double-click body) → `PUT /api/review/:id/threads/:tid/:commentId`; empty ignored.
18. Reply input + button/Enter → `POST /api/review/:id/threads/:tid`; clears optimistically.
19. Draft card: placeholder by anchor; `Comment`/`cancel`; Cmd/Ctrl+Enter; hint `⌘↵ to submit`; body `{filePath, body, line?, side?, endLine?}` (line/side only if >0, endLine only if > line) (I:418-489).
20. Keys (document, non-modal): `]`/`[` next/prev hunk crossing files, `scrollIntoView({block:"center"})`; `l` line numbers; ignored with modifiers, while editing, in fields/contenteditable (use `composedPath()[0]`), or when an overlay/viewer is open (I:779-805, 513-520).
21. Edit mode (worktree exists, file not deleted): `edit` loads `GET …/file?path=` and `&side=base` (404 = new file), `@pierre/diffs/edit` Editor; chips `editing <path> ●`, `save`, `done`, save-state; `PUT …/file?path= {contents}`; Cmd/Ctrl+S; `done` → `discard?` for 4s when dirty; live refresh deferred while dirty and replayed (I:652-689, 905).
22. Live refresh on `review` frames and `task.comment`/`task.update` for the id; drafts survive (A:2307-2335).
23. Footer hint "click a line to comment · threads persist on the task · `[` `]` hunks · `l` line numbers".

### 2.3 Diff modal (from task view CHANGES or MINIMAP)
1. Opens from a CHANGES file row, a MINIMAP bar (with hunk), `◧ open diff`, or a second click on the selected CHANGES tab; default path = first file needing review, else first (A:1251-1278).
2. Backdrop click or Esc closes (field blurred first).
3. Task view does not re-render while the modal is open (A:1469).
4. Menu `<id> / <path>`, status pill, `+adds −dels`, `⤢ full view` (→ `/tasks/<id>/diff?file=`), `esc close`; file bar with first hunk spec and `＋ comment on this file`; single-file diff; legend `c`/`C`/`esc` (I:947-994).
5. `C` opens file draft; Esc closes; no `[` `]` `l` in modal (I:811-827).
6. MINIMAP `initialHunk` scroll retry every 100ms up to 40 tries (I:829-849).
7. No file list, edit mode or send button in the modal.
8. Page key handler returns while the modal is open (A:2161).
9. Closing unmounts and re-renders the task view.

### 2.4 `/tasks/<id>` task view
Data: `GET /api/review/:id/taskview` (A:1019-1032), fetched on entering, on `review` frames, when `updatedAt` moves, on `task.comment`; de-duplicated with an "again" flag; plus `GET /api/board`. Slots written only when HTML changed (A:1401-1416); `keepFocus` for `evComment` and `wsCommitMsg`; `rv` class widens column with a bundle.

TASKS column (A:1342-1363)
1. `TASKS`: working tasks (board order minus closed/archived/deferred, plus the shown task).
2. Row: status dot, title, link; plain click switches in place, modifier keeps native link (A:1456-1460).
3. Footer `[ ] switch task` (· `approve → next` with a bundle).
4. Bundle: `REVIEW · N` / `ALL · M` toggle, default REVIEW, reset on bundle change (A:1631).
5. Tally `X approved · Y rejected · Z left` (REVIEW only).
6. Marks `◆`, `⚠` (no evidence), `✓`/`✕`; approved = `approved` or `closed` (A:1349-1355).
7. Mirrored domain block `review-filter:begin..end` (A:1304-1323) tested by `packages/web/test/review-filter.test.ts`; keep one implementation or retest.
8. `[`/`]` walk the shown list.

Top
9. Crumbs `tasks › <id> › task` (real links).
10. Head: id, title, status chip; chips `worktree <label>` (title = abs path) and `<branch> → <base7>`.
11. Reviewable: `◧ open diff`, `± review page`, note when ready-to-review; else "no changes to review yet".
12. Description or "no description".

Main tabs (A:1037-1103)
13. `EVIDENCE · n` (⚠ if 0), `DIFF · N files`, `COMMENTS · n` as `?tab=` links; `t` cycles; hint.
14. Diff tab mounts the diff once per task (`embedded`, `onOpenFile`), kept across refreshes, dropped on tab/task switch.
15. Diff tab empty "no changes to review yet…" / "the diff view failed to load — reload the page".
16–17. One diff instance at a time across Diff tab, modal and full page.

Evidence tab (A:1060-1085, default)
18. None: "⚠ no evidence on this task" + `tk attach <id> --evidence <file> --kind mock|before|after` hint (`role=status`).
19. Big image is a button wrapping `<img src="/api/issue/<id>/blob/<evId>">`; click focuses the comment box; SVG never inlined.
20. Non-image: `📎 name · mime` link, new tab, `noopener`.
21. Caption: kind pill, name (title `evidence:<id>`), "click the image to comment", `⤢ zoom` (images), `💬 N` (open-toned when open/sent threads exist).
22. Thumbnail strip, `h`/`l` hints, `N / M`, thumbs are `?tab=evidence&evidence=` links; pick uses `replaceState` (A:1105-1112).
23. `h`/`l` step images with wraparound, Evidence tab only (A:1114-1120).
24. Threads on the current evidence as rows linking to the evidence artifact view.
25. `#evComment` (maxlength 4000): Enter sends with `stopPropagation`; `Comment` button; draft kept per task+evidence, cleared when image changes; disabled while busy; `POST /api/review/:id/threads {evidenceId, body}`; toast "commented at evidence:<id>" (A:1122-1141, 1568-1573).
26. No evidence in the payload → falls back to board blob attachments with a mime type.

Comments tab (A:1086-1094)
27. "loading comments…" / load error.
28. `COMMENTS · N` + label; rows: avatar letter, glyph (○ ↗ ✓ ⊘), first line, `→ location`.
29. File threads → file view; evidence threads → `?tab=evidence&evidence=`.
30. Empty "no review comments yet"; note "one comments store — file, line, or evidence…".
31. Read-only.

Verdict (A:1370-1400)
32. Shown for `ready-to-review`, `approved`, `rejected`.
33. `✓ approve` / `✓ approve → next` / `✓ approved` (disabled); `✕ reject` / `✕ rejected`; disabled while busy.
34. `POST /api/issue/:id {status}` → `issue.update` (not `issue.status`).
35. Status change only, no comment; others get a toast.
36. After approve: refresh, then switch to next (decided before the write; bundle order, wrapping, skipping decided ones); no auto-advance after reject or without a bundle.
37. Note "verdict lands on this task only · approve moves to <next title>…".
38. Approving does not merge; closing an approved task lands it.

Doors (A:1822)
39. `agent <harness> · session <id> finished <date>`, `review TUI tk review <id>`, `web <origin>/tasks/<id>?ws=<workspace>` (ws re-added for copy).

Rail (A:1189-1238)
40. Tabs `SESSIONS`, `CHANGES` (default), `WORKSPC`, `MINIMAP`; choice kept across refreshes; ArrowLeft/Right; second click on CHANGES opens the modal; switching does not refetch.
41. CHANGES: `ALL (n files)` / `TO REVIEW (n)`; folder rows `▸ name/` with `●`; file rows with status pill and `●`, link to modal (modifier → full diff new tab), indent `4 + depth*12`px; empty texts; `needsReview` = no thread or any open/sent; note "live from the worktree…".
42. SESSIONS: `AGENT RUNS ON THE TASK`, table `STATUS | SESSION | UPD`, empty "no agent sessions recorded"; data `taskSessions` in the taskview payload.
43. WORKSPC: rows branch, worktree, host, state (`N dirty`/`clean`), pr (http(s) only, `noopener noreferrer`); `commit` (inline form, maxlength 4000, Enter/Esc with stopPropagation, draft and focus kept) → `POST /api/review/:id/commit {message}` (`git commit --all`, never untracked, never pushed) → toast `✓ committed <sha7> on <id>`; `open pr`/`refresh pr` → `POST /api/review/:id/pr {}` → toast `✓ PR #n state — url`; 400 errors toast.
44. MINIMAP: bar per hunk, height `max(8, min(100, size*100))`%, red for del else green, link to modal at hunk; empty "no hunks yet".
45. "loading…" per panel; errors shown.

Task view keys (A:2157-2208): `t` tabs; `[`/`]` prev/next task (not on Diff tab); `h`/`l` images on Evidence; Enter on a focused control is its own action, else opens the task modal; Esc closes overlays and blurs fields.

### 2.5 File artifact view (`/tasks/<id>/file?path=`) (I:1106-1305)
1. `GET /api/review/:id/file?path=[&render=doc]` + `GET …/threads`; 404 "file not in the worktree: <path>"; errors + retry; "loading <path>…".
2. Menu: crumbs `tasks › <id> › file`, `<id>/<path>`, `DOC`/`CODE` pill, counts, `＋ comment on file`.
3. CODE: `@pierre/diffs` `File`, line click → draft (side new), inline thread cards.
4. DOC: server splits blocks (not inside fences), renders with `Bun.markdown.html` (`noHtmlBlocks`, `noHtmlSpans`), `scrubDocHtml`; injected as HTML.
5. DOC gutter `＋` per block → draft with line..endLine; thread placement by overlap; "empty document".
6. Side panel: `Comments · n`, header + send, `SentPanel`, file-level draft, cards sorted by line, doc/code hints and notes.
7. Live refresh on `review` frames.
8. Same reply/edit/status controls.

### 2.6 Evidence artifact view (`/tasks/<id>/file?evidence=`) (I:1308-1410)
1. `GET /api/review/:id` + threads; "evidence not found: <id>"; "loading evidence:<id>…".
2. Menu crumbs `…› evidence`, `<id> / <name>`, `EVIDENCE` pill, counts.
3. Body `evidence:<id> · name · mime`, image (click focuses composer) or chip.
4. Panel: threads at this evidence, header + send, `SentPanel`, persistent composer posting `{evidenceId, body}`.

### 2.7 Image viewer overlay (A:693-710, 1837-1945)
1. Name, `mime · size · i/N`, `‹` `›` (hidden for one), zoom %, `fit`, `delete`, `✕`.
2. Arrows step (wrap, reset), `+`/`=`/`-` zoom ×1.25 clamped 0.25–8, Esc closes.
3. Wheel zoom around cursor ×1.15 (`passive:false`), drag pan with pointer capture, double-click/`fit` reset.
4. Comment box → `POST /api/issue/:id/comment {text}` (issue comment `<text>\n\nevidence:<attId>`), toast, refresh.
5. `delete` → native `confirm(…)` → `issue.detachBlob`; toast; close or move on.
6. Comment bodies render `evidence:ev-…` as inline images, file chips or `<code class=evref>` (A:1830).

### 2.8 Task modal (`?task=<id>`, A:1954-2058)
Attachments/evidence chips, doors row, comments line `comments N · X open Y ✓` / `All resolved` (A:1810), issue comments with `evidence:` rendering, comment box (`issue.comment`), edit status/priority/title/description (`issue.update`).

## 3. Data and endpoints — the porting gap

Verbs today via `/api/rpc`: `board.get`, `issue.update`, `issue.status`, `issue.comment`, `issue.detachBlob`, `issue.claim`, `issue.archive`, `issue.unarchive`, `sprint.add/remove`, `issue.show`, `comments.list`, `comments.send`, `comments.status`, `runtime.list`, `inbox.*`, `workspaces.list`, `issue.syncReport`, fan-out read verbs.

Hand-written REST routes with no verb (must become verbs under W9):

| Route | Used by | Notes |
|---|---|---|
| `GET /api/review/:id` | diff, evidence view | `ReviewPayload {id, branch, worktree, base, head, commits, files, counts, patch, patchError, evidence[]}`; `reviewPayloadFor` (R:140+) falls back to a frozen snapshot when the branch is gone |
| `GET /api/review/:id/taskview` | task view | stats, changes tree, minimap, artifacts, evidence, sessions, workspace, comments; `runtime.list` is not a substitute |
| `GET /api/review/:id/file?path=[&side=base][&render=doc]` | file view, edit | guarded worktree read; `no_worktree`/`escape`/`missing` → 404/400; `side` must be `base` or absent |
| `PUT /api/review/:id/file?path=` | edit save | guarded write; 400 if contents not a string |
| `POST /api/review/:id/commit` | WORKSPC | `commitWorktree` → `{ok, sha, report}` |
| `POST /api/review/:id/pr` | WORKSPC | `prCreate` → `{ok, op, pr}` |
| `GET /api/review/:id/threads` | diff, artifact views | `ReviewThreadList`; compare with `comments.list` before substituting |
| `POST /api/review/:id/threads` | diff, evidence | `threadInputFrom` (R:475-492) normalisation; no verb creates a thread |
| `POST /api/review/:id/threads/:tid` | reply | no verb |
| `PUT /api/review/:id/threads/:tid/:commentId` | edit | no verb; sets `editedAt` |
| `POST /api/review/:id/threads/:tid/status` | lifecycle | rejects `sent`; compare with `comments.status` |
| `POST /api/review/:id/threads/:tid/resolve` | legacy toggle | unused by the page, still live |
| `POST /api/review/:id/comments/send` | send to agent | `comments.send` exists; check it returns cards and counts |
| `GET /api/issue/:id/blob/:ref` | images | binary; keep as a REST route with its security headers |
| `POST /api/issue/:id[/comment\|/detach-blob\|…]` | verdict, viewer | thin wrappers; use `issue.update`, `issue.comment` (`body`, REST maps `text`), `issue.detachBlob` |
| `GET /api/board` | everything | wraps `board.get` and adds `harnesses`; the verb lacks it |
| `GET /api/status`, `POST /api/open`, `POST /api/stop` | picker, stop | |
| `GET /events` (SSE) | live | the new app uses `/ws` instead |
| `GET /assets/review-island.js` | island | replaced by the port |

Live frames today (`/events`): named `task` (`WatchEvent`) and `review` (`{id, reason: worktree|branch}`) frames, `data: reload`; `review` frames come from watchers on each task worktree and `refs/heads`/`packed-refs`, re-derived from the board every few seconds; resync on reconnect; 100ms burst debounce; toasts for `task.status` → ready-to-review/approved/rejected, `task.comment` notes, review comments opened, and "N review comment(s) sent". The new app's `/ws` must carry the `review` (worktree/branch) frames too, not only task events.

## 4. Things a port could silently drop
1. URL is the state (`tab`, `evidence`, `file`, `path`, `review`, `task`); bundle carried in every link; image pick uses `replaceState`; `?review=` dropped on switching to a plain view.
2. `/review` rewrites itself to `/tasks/<id>/diff` with `replaceState`.
3. `?ws=` handling and qualified forms.
4. Keyboard rules (typing, modifiers, overlays; island vs task-view ownership of `[` `]` `l` `h` `t`; modal uses `C`; Enter `stopPropagation` in the two inputs; `composedPath()[0]`).
5. Drafts survive refresh (evidence comment, commit message with focus/caret, island drafts/replies/edits); dirty edit defers live refresh; send is single-flight; modal blocks task re-render; Diff tab mounted once per task.
6. One diff instance at a time, or per-instance state.
7. Scroll/hunk jump across files; minimap retry loop and the shadow-root selector; `initialFile` seeding.
8. Content-keyed highlight caches.
9. Thread semantics: status machine, `needsReview`, counting rules, legacy threads without status, anchors, authorship, `[review …]` prefix stripping.
10. Security: blob CSP + `nosniff` + `no-store`; SVG only via `<img>`; doc HTML scrubbed; event text via text nodes; guard requires JSON writes, same-origin, host allowlist; `x-tk-project`; 1 MiB cap.
11. Native `confirm()` on delete; two-click patterns elsewhere.
12. Write errors toast without replacing the view; failed load replaces the view with retry.
13. Bundle tally vocabulary (approved = approved or closed) and column marks; `ALL` excludes closed/archived/deferred.
14. Toast rules, debounce, reconnect resync.
15. Theme follows `<html data-theme>` live.
16. Small items: `rv` widening, `⚠` no evidence, tab counts, "to review" count, `age()` formats, size formats, maxlength 4000, modal legend.

## 5. Suggested verbs
`review.get`, `review.taskview`, `review.file.read` (side, render), `review.file.write`, `review.thread.create` / `reply` / `editComment` / `setStatus` / `list`, `review.send` (or extended `comments.send`), `workspace.commit`, `workspace.pr`; `board.get` gains `harnesses`; blobs stay a REST route.

## 6. Latent bugs found — decided by Yuri 2026-11-21
1. The diff modal's key legend advertises `c` (comment on a line) but only `C` (comment on the file) is wired. **Decided: drop `c` from the legend; keep only `C`.** (Applies to 2.3 items 4–5.)
2. The image viewer's comment box writes a plain issue comment, not a review thread, so it never appears in the Evidence tab's threads, the counts, or "send to agent". **Decided: the viewer's box writes a review thread on that image, the same as the Evidence tab's box (`{evidenceId, body}`).** (Applies to 2.7 item 4.)
3. `/api/issue/:id/comment` takes `text` while the verb takes `body` (disappears once the app calls the verb).
