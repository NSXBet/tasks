# Plannotator TUI — what it is and what tk would copy

Read-only research, 2026-11-21. Inferences marked [inferred].

## Where it lives
- **plannotator-tui**: https://github.com/plannotator/plannotator-tui — a separate Rust program (ratatui 0.30, pulldown-cmark, tui-markdown), v0.10.0 (2026-11-15), MIT. Crates: app, `-schema` (anchors/annotations), `-hosts` (agent transcript readers), `-review` (diffs). `brew install plannotator/tap/plannotator-tui`.
- **Herdr plugin** "Herdr Annotate": https://github.com/plannotator/herdr-annotate — downloads the pinned TUI binary, adds "terminal text" capture, ships a skill.
- Not part of the main Plannotator repo; the installed Plannotator (0.29.1) has no TUI command.
- **It has no Inbox.** No threads, no question cards, no replies. Inbox-in-the-terminal exists only as third-party Herdr panes (e.g. https://github.com/atayarani/herdr-plannotator-inbox) that poll the web Inbox's local HTTP routes every 3s, render question cards (single, multiple, free text), send one combined reply, and offer "open in browser" for images.

## What it annotates
- A Markdown file or a folder (tree with per-file note counts).
- The agent's last reply, read from the agent's own transcript (Claude Code, Codex, pi, omp, Copilot CLI, Droid, Hermes, OpenCode, …).
- A terminal pane's output (Herdr).
- A git diff or PR: split/unified, hunk/file navigation, viewed marks, whole-file view, go-to-definition, suggest-code, per-file and whole-change notes. Posts nothing to GitHub.
- Not HTML, not images (image paths can be attached to a note).

## How you annotate
- Select with the mouse or `v`/`V` plus vim motions; then `a` looks good, `c` comment, `d` delete, `y` copy. Block-level: `j`/`k` focus a block, then `a`/`c`/`d`.
- Notes rail on the right, search, `$EDITOR` handoff, reload re-anchors notes, keys/colours/widths/placement configurable in `~/.config/plannotator-tui/config.toml`.

## How it gets back to the agent (the loop)
1. The agent writes a file and runs `plannotator-tui herdr open <file> [--gate]`, then ends its turn (the skill says don't wait or poll).
2. A pane opens (overlay, split or popup) knowing which agent pane asked.
3. The person annotates; each note is saved to JSON immediately.
4. `E` sends new or edited notes; `A` approves in gate mode.
5. The TUI renders numbered feedback (`## 1. (line 12) Feedback on: "<quote>"` + `> comment`) and types it into the agent as its next message (`herdr agent prompt <pane> <text>`; or a configurable delivery command with exit codes 0 delivered / 75 busy, keep pending / 69 no agent, copy; or the clipboard).
6. The agent's next message is the feedback, "The user approved.", or "# Approved with Notes".
- Gate mode can also write a decision JSON to a result file with strict exit codes.
- It does **not** use the web Inbox's store, MCP tool or wake path; its notes live in its own folder.

## How it renders (the hard part for tk's TUI)
- Each Markdown block is rendered on its own, cached, aligned back to its source bytes, then wrapped: every screen cell knows its block and source byte.
- Selection is anchor/head cells converted to a source byte range.
- An anchor stores the quote, 32 chars of context each side, the byte range, a block hint and the file's hash; reload re-finds notes by the quote; unfound notes become "outdated" but are still sent.
- tk's TUI today degrades the markdown tool to a block/word cursor; copying this needs a per-cell source map in OpenTUI [inferred: OpenTUI's hit-testing not checked].

## What a tk TUI would copy (one line each)
1. Per-block render with a cell → source-offset map (replaces the block/word cursor).
2. Anchors by quote + context + range + hash, re-found on reload, "outdated" kept.
3. Visual-mode and mouse selection, then `a`/`c`/`d`.
4. Three note kinds, notes rail, multi-line comment box.
5. One numbered-feedback renderer shared by every delivery path.
6. Delivery: for tk, the natural path is the task record (review thread / chat message) plus the session wake (D6), with clipboard fallback [design call].
7. Approve gate mapped to tk's approve/reject verdict.
8. A `tk annotate <file|id>` launcher that opens beside the agent and a skill line "open, then end your turn".
9. Last-reply review (read the agent transcript) and diff review with per-side line anchors.
10. Config file for placement, theme, widths, keys.
11. Headless snapshot for tests.
12. Inbox threads and question cards in the TUI: copy the third-party pane's behaviour, but fed by tk's own daemon, not HTTP polling.
