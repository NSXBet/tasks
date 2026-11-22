import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { buildInbox, initialInboxFilter, shortProjectKey, skippedLine, workspaceKey, type FanoutEnvelope, type InboxIssue, type InboxRow } from "@tasks/surface";
import type { InboxSource, InboxWorkspace } from "../inbox.js";
import { navWidth, useApp } from "./context.js";
import type { RouteEntry } from "./routes.js";
import { colors, statusColor } from "../theme.js";
import { relativeAge, truncate } from "../format.js";

/**
 * The Inbox view (`5` / `I`): open work across every registered project,
 * newest updated first, one row per task (project · id · status · title · age).
 * Data and shaping come from the daemon fan-out and `@tasks/surface`
 * (`buildInbox`); this file is rendering, keys and the live refresh only.
 *
 * Keys: j/k move · enter open the task · p project picker (all + each
 * registered project) · a all projects · esc back to the list.
 */

/** Coalesce an event burst into one reload (same window as the board's). */
const INBOX_DEBOUNCE_MS = 100;

/** What `AppState.inbox` carries. */
export interface InboxViewState {
  /** False when the TUI has no daemon source (the view says so). */
  readonly enabled: boolean;
  /** The first load finished (rows may still be empty). */
  readonly loaded: boolean;
  readonly error: string | null;
  readonly rows: readonly InboxRow[];
  /** Registry entries for the picker, in `workspaces.list` order. */
  readonly workspaces: readonly InboxWorkspace[];
  /** Registry key being shown; null = all projects. */
  readonly filter: string | null;
  /** One dim line naming projects the daemon could not read; null when none. */
  readonly skipped: string | null;
}

/**
 * Inbox model hook, owned by the App: loads on first entry into the view, then
 * stays subscribed to the cross-project stream and re-reads (debounced) on
 * every event. The filter starts on the project the TUI was started in, else all.
 */
export const useInboxModel = (source: InboxSource | null, root: string, active: boolean): readonly [InboxViewState, (key: string | null) => void] => {
  const [activated, setActivated] = useState(false);
  const [filter, setFilterState] = useState<string | null>(null);
  const [data, setData] = useState<{ readonly result: FanoutEnvelope<readonly InboxIssue[]>; readonly workspaces: readonly InboxWorkspace[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seeded = useRef(false);
  if (active && !activated) setActivated(true);

  useEffect(() => {
    if (source === null || !activated) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (): Promise<void> => {
      try {
        const [workspaces, result] = await Promise.all([source.workspaces(), source.list()]);
        if (cancelled) return;
        if (!seeded.current) {
          seeded.current = true;
          // Started inside a workspace: filter on it ("all" is one key away); outside any: all.
          const own = workspaces.find((w) => w.path === root || w.key === workspaceKey(root));
          setFilterState(initialInboxFilter(own?.path ?? null, workspaces));
        }
        setData({ result, workspaces });
        setError(null);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      }
    };
    const stop = source.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(() => { void load(); }, INBOX_DEBOUNCE_MS);
    });
    void load();
    return () => { cancelled = true; clearTimeout(timer); stop(); };
  }, [source, activated, root]);

  const model = useMemo(() => (data === null ? null : buildInbox(data.result, filter)), [data, filter]);
  const setFilter = useCallback((key: string | null): void => setFilterState(key), []);
  const state: InboxViewState = useMemo(() => ({
    enabled: source !== null,
    loaded: data !== null,
    error,
    rows: model?.rows ?? [],
    workspaces: data?.workspaces ?? [],
    filter,
    skipped: model === null ? null : skippedLine(model.skipped),
  }), [source, data, error, model, filter]);
  return [state, setFilter];
};

const KEY_W = 12;
const ID_W = 12;
const STATUS_W = 16;

/** The end of a path (the project folder is what identifies it), `…`-led when cut. */
const tail = (path: string, max: number): string => (path.length <= max ? path : `…${path.slice(path.length - max + 1)}`);

const filterLabel = (state: InboxViewState): string =>
  state.filter === null ? "all projects" : shortProjectKey(state.filter);

export const InboxView = () => {
  const { state, actions } = useApp();
  const { width } = useTerminalDimensions();
  const inbox = state.inbox;
  const [cursor, setCursor] = useState(0);
  /** Picker highlight; null = closed. Index 0 is "all projects". */
  const [picker, setPicker] = useState<number | null>(null);
  const rows = inbox.rows;
  const at = Math.min(cursor, Math.max(0, rows.length - 1));
  const root = state.store.surface.store.root;
  const options: readonly { readonly key: string | null; readonly label: string; readonly path: string }[] = useMemo(
    () => [{ key: null, label: "all projects", path: "" }, ...inbox.workspaces.map((w) => ({ key: w.key, label: shortProjectKey(w.key), path: w.path }))],
    [inbox.workspaces],
  );

  const open = (row: InboxRow): void => {
    if (row.project.path === root || row.project.key === workspaceKey(root)) { actions.openTask(row.id); return; }
    // The TUI is bound to one workspace store for its lifetime: another project's task cannot open here.
    actions.notify(`${row.qualifiedId} is in another project — run tk-tui ${row.project.path}`);
  };

  useKeyboard((key) => {
    if (state.composer.mode !== "closed" || state.helpOpen || state.modalId !== null || state.paletteOpen || state.diffOpen) return;
    if (picker !== null) {
      if (key.name === "j" || key.name === "down") setPicker(Math.min(options.length - 1, picker + 1));
      else if (key.name === "k" || key.name === "up") setPicker(Math.max(0, picker - 1));
      else if (key.name === "return" || key.name === "enter") { actions.setInboxFilter(options[picker]?.key ?? null); setCursor(0); setPicker(null); }
      else if (key.name === "escape") setPicker(null);
      return;
    }
    if (key.name === "j" || key.name === "down") setCursor(Math.min(rows.length - 1, at + 1));
    else if (key.name === "k" || key.name === "up") setCursor(Math.max(0, at - 1));
    else if (key.name === "return" || key.name === "enter") { const row = rows[at]; if (row !== undefined) open(row); }
    else if (key.sequence === "p") setPicker(Math.max(0, options.findIndex((o) => o.key === inbox.filter)));
    else if (key.sequence === "a") { actions.setInboxFilter(null); setCursor(0); }
    else if (key.name === "escape") actions.setView("list");
  });

  const now = new Date();
  const pathWidth = Math.max(10, width - navWidth(state) - KEY_W - 10);
  const titleWidth = Math.max(12, width - navWidth(state) - (1 + KEY_W + 1 + ID_W + 1 + STATUS_W + 1 + 4 + 2));

  return (
    <box style={{ flexGrow: 1, flexDirection: "column", backgroundColor: colors.bg }}>
      <box style={{ height: 1, flexDirection: "row", backgroundColor: colors.panel }}>
        <text>
          <span fg={colors.band}>{" INBOX "}</span>
          <span fg={colors.dim}>{"project: "}</span>
          <span fg={colors.text}>{filterLabel(inbox)}</span>
          <span fg={colors.dim}>{` · ${rows.length} open · p project · a all · ↵ open`}</span>
        </text>
      </box>
      {picker !== null ? (
        <box style={{ flexGrow: 1, flexDirection: "column" }} borderStyle="rounded" borderColor={colors.band} title=" project ">
          {options.map((option, index) => (
            <box key={option.key ?? "all"} style={{ height: 1, flexDirection: "row" }} backgroundColor={index === picker ? colors.selection : colors.bg}
              onMouseDown={() => { actions.setInboxFilter(option.key); setCursor(0); setPicker(null); }}>
              <text>
                <span fg={index === picker ? colors.band : colors.dim}>{index === picker ? " ▎" : "  "}</span>
                <span fg={colors.text}>{` ${option.label.padEnd(KEY_W)}`}</span>
                <span fg={colors.dim}>{`${option.key === inbox.filter ? "● " : "  "}${tail(option.path, pathWidth)}`}</span>
              </text>
            </box>
          ))}
        </box>
      ) : (
        <scrollbox style={{ flexGrow: 1 }} stickyScroll={false}>
          {!inbox.enabled ? <text fg={colors.dim} content=" inbox needs the tk daemon (not available in this session)" /> : null}
          {inbox.enabled && inbox.error !== null ? <text fg={colors.red} content={` daemon: ${truncate(inbox.error, 80)}`} /> : null}
          {inbox.enabled && inbox.error === null && !inbox.loaded ? <text fg={colors.dim} content=" loading…" /> : null}
          {inbox.loaded && rows.length === 0 ? <text fg={colors.dim} content={` no open work in ${filterLabel(inbox)}`} /> : null}
          {rows.map((row, index) => (
            <box key={row.qualifiedId} style={{ height: 1, flexDirection: "row" }} backgroundColor={index === at ? colors.selection : colors.bg}
              onMouseDown={() => { setCursor(index); open(row); }}>
              <text>
                <span fg={statusColor(row.status)}>{"●"}</span>
                <span fg={colors.cyan}>{` ${truncate(row.shortKey, KEY_W).padEnd(KEY_W)}`}</span>
                <span fg={colors.text}>{` ${truncate(row.id, ID_W).padEnd(ID_W)}`}</span>
                <span fg={statusColor(row.status)}>{` ${truncate(row.status, STATUS_W).padEnd(STATUS_W)}`}</span>
                <span fg={colors.text}>{` ${truncate(row.title, titleWidth).padEnd(titleWidth)}`}</span>
                <span fg={colors.dim}>{` ${(row.updatedAt === null ? "" : relativeAge(row.updatedAt, now)).padStart(4)}`}</span>
              </text>
            </box>
          ))}
        </scrollbox>
      )}
      {inbox.skipped === null ? null : <text fg={colors.dim} content={` ${inbox.skipped}`} />}
    </box>
  );
};

/** Deep link `tk://inbox`. */
export const inboxRoute: RouteEntry = { kind: "inbox", path: ["inbox"], apply: (sink) => { sink.setView("inbox"); } };
