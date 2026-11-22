import { useApp } from "./context.js";
import type { RouteEntry } from "./routes.js";
import { colors } from "../theme.js";

const sections: readonly { readonly title: string; readonly lines: readonly string[] }[] = [
  { title: "navigate", lines: [
    "nav rail (left): click views or use 1/2/3/4/5 · b/g/i shortcuts too · \\ hides / shows the rail",
    "a task's pages — t task view · v diff · o artifact — open from the list, board or detail; esc returns",
    ": command palette — every command with its key, type to filter",
    "/ search · n new issue · ? this help · ctrl+c/ctrl+q quit",
  ] },
  { title: "task modal (enter on a board card, or e)", lines: [
    "board stays visible behind; esc closes; ↵ edit title in composer",
    "s/r/o status · +/- priority · a claim · d close (asks ↵/y · n)",
    "ready-to-review: v opens the diff · s only toasts (no start-work)",
    "! sprint toggle (active sprint ⇄ backlog) · icebox tab = archived",
    "E description · c comment · @ assignee · , labels · D/X dependencies",
  ] },
  { title: "list", lines: ["j/k move · enter detail · tab filters", "t open the highlighted task's task view · v its diff (click the doors line too) · s on a ready-to-review task only toasts (no start-work)"] },
  { title: "task view (t on a task · tk://task)", lines: [
    "◧ v open diff · V diff modal · c comment · a annotate the description · q quit — no start-work key",
    "main tabs EVIDENCE │ DIFF │ COMMENTS │ MESSAGES (opens on Evidence): tab cycles them · click a tab",
    "EVIDENCE: one large image · h / l previous / next image · c comment on the image (evidence:<id>) · ⚠ when the task has none",
    "DIFF: the full diff in place — the diff's own keys win here (] [ hunk · . , file · 1 2 layout · l line numbers · c note · …)",
    "COMMENTS: every comment of the task with where it was made (file · line · evidence · task) · c comment",
    "A ✓ approve → next task of the filtered list · X ✕ reject (stays)",
    "shift+tab rail tabs: SESSIONS │ CHANGES │ WORKSPC │ MINIMAP · j/k rail rows · ↵ diff modal (CHANGES / MINIMAP)",
    "J/K artifacts · o open artifact (or the CHANGES file row after j/k) — Evidence tab",
    "[ / ]  previous / next task of the TASKS column (Evidence and Comments tabs) · click a TASKS row  open that task",
    "review filter (tk review a b c): TASKS shows Review N │ All M · F flips it · ✓ ✗ left tallies · ◆ in the bundle · ⚠ no evidence",
    "WORKSPC: C commit (tracked + staged, message prompt, never pushed) · P open pr (tk pr create)",
    "below 130 columns the TASKS column hides (a REVIEW i/n line stands in); below 100 the rail hides; the worktree chip stays",
  ] },
  { title: "diff modal (↵ on a CHANGES file / MINIMAP bar, V)", lines: [
    "the task stays behind · j/k hunk · c comment on the hunk's line · C comment on the whole file",
    "f ⤢ full view on the same file and hunk · esc close (back to the task, rail kept)",
  ] },
  { title: "annotator (a on the task view · o on a .md artifact · tk://annotate/<id>[?file=] · tk-tui annotate <file|task>)", lines: [
    "blocks: j/k block · g/G first/last · ctrl+d/u half page · a looks good · c comment · d delete · x clear the block's notes · y copy",
    "select: v then h j k l w b e 0 $ · V whole rows · mouse drag · i move the cursor first · enter toolbar, or straight away a/c/d/y",
    "comment box: enter save · shift+enter / alt+enter / ctrl+j new line · esc cancel",
    "notes rail (right): z hide/show · tab walk it (j/k · enter go to · e edit · x remove) · ● new · ✓ sent · ⚠ outdated (its text is gone; kept and still sent)",
    "/ search the text as shown (smart case) · n/N next/previous · E send new and edited notes · R resend all — numbered feedback to the agent's session",
    "notes are review comments on the task (tk comments <id>); reloads re-find them by their quote · esc back to the task",
    "the agent's last reply: palette \"annotate the agent's last reply\" or tk-tui annotate --last [--session <sid>] [--task <id>] — notes go to that session",
  ] },
  { title: "artifact view (o on an artifact · tk://artifact)", lines: [
    "CODE: numbered lines · EVIDENCE: the image + its ▣ evidence:<id> row · a .md file opens in the annotator",
    "j/k line · g/G first/last",
    "c comment on the line (path:line) · C comment on the whole file",
    "esc back to the task · reads stay inside the task worktree (refused: outside the worktree)",
  ] },
  { title: "board", lines: ["h/l column · j/k card · enter modal · x jump to top blocker"] },
  { title: "graph", lines: ["j/k walk nodes · enter center (enter again → detail)"] },
  { title: "insights", lines: ["tab next panel · j/k row · enter detail"] },
  { title: "inbox (5 · I · tk://inbox)", lines: [
    "what agents wrote and what waits for review, across every registered project, grouped as the web Inbox: Stopped on you · Holding up work · Waiting on you · New · Ready to review · Sent · Quiet",
    "j/k move · enter opens a message row's thread (a Ready to review row opens the task view; another project's task: the toast gives the tk-tui command)",
    "p project picker (all + each registered project; j/k, enter) · a all projects · Q show/hide Quiet · u mark unread · esc back",
    "thread (also the task view's MESSAGES tab): j/k choice · J/K card · space pick · enter on Other types · o other · s skip · r accept recommended",
    "n the card's note · m the reply note · S or ctrl+enter send one reply (answers + note) · typing lines: enter keep, esc drop · esc back",
    "starts on the project the TUI was started in (a all), or on all outside a workspace · live from the cross-project stream",
  ] },
  { title: "review (tk review <id> · v on a task)", lines: [
    "keys are hunk's own: ] [ hunk · . , file · 1 2 unified/split · g G first/last hunk · q quit",
    "c note · R reply · E edit note · J K next/prev thread",
    "x ✓ done · D ✕ remove (again: reopen) · S send open comments to the agent (one batch)",
    "e edit hunk inline (ctrl+s save · esc cancel) — writes the worktree file",
    "aliases: j k step hunk · p split",
    "s files pane · l line numbers · a notes rail · t theme (cycles)",
    "z context (whole diff, ±25 lines; hunk's z is per hunk)",
    "/ search files · v select hunks · y copy (OSC 52) · esc clear selection",
    "i line cursor: j k line · h l side · v V select · a good · c comment · d delete · y copy · x clear · E send new · R resend all · esc",
    "C note on the whole file · N note on the whole change · m viewed · drag with the mouse to select lines",
    "o open the selected file as a file in the artifact view · evidence lives in the task view's Evidence tab",
    "live: commits and edits in the task worktree re-render the diff (no refresh key)",
    "watching worktree ● = live watcher running",
  ] },
  { title: "anywhere", lines: ["esc close/back/clear search · statusbar shows counts + hints"] },
];

/** Full-screen key reference; any key closes it. */
export const HelpOverlay = () => {
  const { state } = useApp();
  void state;
  return (
    <box style={{ flexGrow: 1, flexDirection: "column", paddingLeft: 2, paddingTop: 1 }} borderStyle="rounded" borderColor={colors.band} title=" tk-tui keys ">
      <scrollbox style={{ flexGrow: 1 }}>
        {sections.map((section) => (
          <box key={section.title} style={{ flexDirection: "column", marginBottom: 1 }}>
            <text fg={colors.band} content={section.title} />
            {section.lines.map((line) => (
              <text key={line} fg={colors.text} content={`  ${line}`} />
            ))}
          </box>
        ))}
      </scrollbox>
    </box>
  );
};

/** Deep link `tk://help`. */
export const helpRoute: RouteEntry = { kind: "help", path: ["help"], apply: (sink) => { sink.openHelp(); } };