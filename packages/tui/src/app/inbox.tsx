import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import {
  buildMessageInbox, INBOX_GROUPS, INBOX_GROUPS_CLOSED_BY_DEFAULT, initialInboxFilter, shortProjectKey, skippedLine, workspaceKey,
  type FanoutEnvelope, type InboxGroupId, type InboxMessageLike, type InboxReviewLike, type InboxTaskRow,
} from "@tasks/surface";
import type { InboxSource, InboxWorkspace } from "../inbox.js";
import { ageOf, loadSeen, saveSeen } from "../messages.js";
import { navWidth, useApp } from "./context.js";
import type { RouteEntry } from "./routes.js";
import { ThreadPane, type ThreadApi } from "./thread.js";
import { colors } from "../theme.js";
import { truncate } from "../format.js";

/**
 * The Inbox view (`5` / `I`), the web Inbox's counterpart (tasks-k6bx, D18):
 * the tasks an agent wrote on and the tasks waiting for review, across every
 * registered project, grouped as Plannotator groups threads (Stopped on you,
 * Holding up work, Waiting on you, New since you looked, Ready to review,
 * Sent, Quiet). The grouping is shared code in `@tasks/surface`
 * (`buildMessageInbox`); this file is rendering, keys and the live refresh.
 *
 * Rows: unread mark · project · id · title · who asked · age · open questions ·
 * Stopped / Holds up. Enter on a message row opens its thread (`ThreadPane`:
 * the agent's message, question cards, one Send); on a Ready to review row it
 * opens the task view. Read marks live in `<state dir>/tui-inbox-seen.json`.
 *
 * Keys: j/k move · enter open · p project picker (all + each registered
 * project) · a all projects · Q show/hide Quiet · u mark unread · esc back
 * (thread → list → task list).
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
  readonly rows: readonly InboxTaskRow[];
  /** Registry entries for the picker, in `workspaces.list` order. */
  readonly workspaces: readonly InboxWorkspace[];
  /** Registry key being shown; null = all projects. */
  readonly filter: string | null;
  /** One dim line naming projects the daemon could not read; null when none. */
  readonly skipped: string | null;
  /** Counts up with every load: a thread open on a row re-reads when it changes. */
  readonly version: number;
  readonly source: InboxSource | null;
  /** Reads the row up to `at` (never moves a marker back). */
  readonly markSeen: (qualifiedId: string, at: string) => void;
  /** Takes the look back: the row reads as unread again. */
  readonly markUnread: (qualifiedId: string) => void;
}

interface Loaded {
  readonly messages: FanoutEnvelope<readonly InboxMessageLike[]>;
  readonly reviews: FanoutEnvelope<readonly InboxReviewLike[]>;
  readonly workspaces: readonly InboxWorkspace[];
}

/**
 * Inbox model hook, owned by the App: loads on first entry into the view, then
 * stays subscribed to the cross-project stream and re-reads (debounced) on
 * every event. The filter starts on the project the TUI was started in, else all.
 */
export const useInboxModel = (source: InboxSource | null, root: string, active: boolean): readonly [InboxViewState, (key: string | null) => void] => {
  const [activated, setActivated] = useState(false);
  const [filter, setFilterState] = useState<string | null>(null);
  const [data, setData] = useState<Loaded | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [seen, setSeen] = useState<Readonly<Record<string, string>>>(() => loadSeen());
  const seenRef = useRef(seen);
  seenRef.current = seen;
  const seeded = useRef(false);
  if (active && !activated) setActivated(true);

  useEffect(() => {
    if (source === null || !activated) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (): Promise<void> => {
      try {
        const [workspaces, messages, reviews] = await Promise.all([source.workspaces(), source.messages(), source.reviews()]);
        if (cancelled) return;
        if (!seeded.current) {
          seeded.current = true;
          // Started inside a workspace: filter on it ("all" is one key away); outside any: all.
          const own = workspaces.find((w) => w.path === root || w.key === workspaceKey(root));
          setFilterState(initialInboxFilter(own?.path ?? null, workspaces));
        }
        setData({ messages, reviews, workspaces });
        setVersion((n) => n + 1);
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

  const model = useMemo(() => (data === null ? null : buildMessageInbox(data.messages, data.reviews, seen, filter)), [data, seen, filter]);
  const setFilter = useCallback((key: string | null): void => setFilterState(key), []);
  const markSeen = useCallback((qualifiedId: string, at: string): void => {
    const current = seenRef.current[qualifiedId];
    if (current !== undefined && current >= at) return;
    const next = { ...seenRef.current, [qualifiedId]: at };
    seenRef.current = next;
    saveSeen(next);
    setSeen(next);
  }, []);
  const markUnread = useCallback((qualifiedId: string): void => {
    if (seenRef.current[qualifiedId] === undefined) return;
    const { [qualifiedId]: _dropped, ...rest } = seenRef.current;
    seenRef.current = rest;
    saveSeen(rest);
    setSeen(rest);
  }, []);
  const state: InboxViewState = useMemo(() => ({
    enabled: source !== null,
    loaded: data !== null,
    error,
    rows: model?.rows ?? [],
    workspaces: data?.workspaces ?? [],
    filter,
    skipped: model === null ? null : skippedLine(model.skipped),
    version,
    source,
    markSeen,
    markUnread,
  }), [source, data, error, model, filter, version, markSeen, markUnread]);
  return [state, setFilter];
};

/** The rows that wait on the person: the nav rail's Inbox count. */
export const waitingCount = (rows: readonly InboxTaskRow[]): number =>
  rows.filter((row) => row.group === "stopped" || row.group === "holding" || row.group === "waiting" || (row.unread && row.group !== "sent" && row.group !== "quiet")).length;

const KEY_W = 10;
const ID_W = 12;
const AUTHOR_W = 10;

/** The end of a path (the project folder is what identifies it), `…`-led when cut. */
const tail = (path: string, max: number): string => (path.length <= max ? path : `…${path.slice(path.length - max + 1)}`);

const filterLabel = (state: InboxViewState): string =>
  state.filter === null ? "all projects" : shortProjectKey(state.filter);

const GROUP_LABEL = new Map(INBOX_GROUPS.map((group) => [group.id, group.label] as const));
const GROUP_COLOR: Readonly<Record<InboxGroupId, string>> = {
  stopped: colors.red, holding: colors.yellow, waiting: colors.orange, new: colors.cyan, review: colors.accent, sent: colors.green, quiet: colors.dim,
};

export const InboxView = () => {
  const { state, actions } = useApp();
  const { width, height } = useTerminalDimensions();
  const inbox = state.inbox;
  const [cursor, setCursor] = useState(0);
  /** Picker highlight; null = closed. Index 0 is "all projects". */
  const [picker, setPicker] = useState<number | null>(null);
  /** The row whose thread is open (kept as opened: the list may regroup under it). */
  const [opened, setOpened] = useState<InboxTaskRow | null>(null);
  const [quietOpen, setQuietOpen] = useState(!INBOX_GROUPS_CLOSED_BY_DEFAULT.has("quiet"));
  const rows = useMemo(() => inbox.rows.filter((row) => row.group !== "quiet" || quietOpen), [inbox.rows, quietOpen]);
  const quietHidden = inbox.rows.filter((row) => row.group === "quiet").length;
  const at = Math.min(cursor, Math.max(0, rows.length - 1));
  const root = state.store.surface.store.root;
  const options: readonly { readonly key: string | null; readonly label: string; readonly path: string }[] = useMemo(
    () => [{ key: null, label: "all projects", path: "" }, ...inbox.workspaces.map((w) => ({ key: w.key, label: shortProjectKey(w.key), path: w.path }))],
    [inbox.workspaces],
  );

  const openTask = (row: InboxTaskRow): void => {
    if (row.project.path === root || row.project.key === workspaceKey(root)) { actions.openTask(row.id); return; }
    // The TUI is bound to one workspace store for its lifetime: another project's task cannot open here.
    actions.notify(`${row.qualifiedId} is in another project — run tk-tui ${row.project.path}`);
  };
  const open = (row: InboxTaskRow): void => {
    // A ready-to-review row opens the task view (and its diff) as before; a message row opens its thread.
    if (row.group === "review" || inbox.source === null) { openTask(row); return; }
    inbox.markSeen(row.qualifiedId, row.at ?? new Date().toISOString());
    setOpened(row);
  };

  useKeyboard((key) => {
    if (state.composer.mode !== "closed" || state.helpOpen || state.modalId !== null || state.paletteOpen || state.diffOpen) return;
    if (opened !== null) return; // the thread owns its keys (esc → back, through onBack)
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
    else if (key.sequence === "Q") setQuietOpen((value) => !value);
    else if (key.sequence === "u") { const row = rows[at]; if (row !== undefined) inbox.markUnread(row.qualifiedId); }
    else if (key.name === "escape") actions.setView("list");
  });

  const api: ThreadApi | null = useMemo(() => {
    const source = inbox.source;
    if (opened === null || source === null) return null;
    return {
      load: () => source.thread(opened.project.path, opened.id),
      answer: (params) => source.answer(opened.project.path, params),
    };
  }, [inbox.source, opened]);

  const now = Date.now();
  const rail = navWidth(state);
  const pathWidth = Math.max(10, width - rail - KEY_W - 10);
  const titleWidth = Math.max(10, width - rail - (2 + 2 + KEY_W + 1 + ID_W + 1 + 1 + AUTHOR_W + 1 + 4 + 1 + 3 + 9));

  if (opened !== null && api !== null) {
    return (
      <box style={{ flexGrow: 1, flexDirection: "column", backgroundColor: colors.bg }}>
        <box style={{ height: 1, flexDirection: "row", backgroundColor: colors.panel }}>
          <text>
            <span fg={colors.band}>{" THREAD "}</span>
            <span fg={colors.cyan}>{opened.shortKey}</span>
            <span fg={colors.text}>{` ${opened.id} `}</span>
            <span fg={colors.dim}>{truncate(`${opened.title} · ${opened.status} · esc back`, Math.max(10, width - rail - opened.shortKey.length - opened.id.length - 14))}</span>
          </text>
        </box>
        <ThreadPane
          task={opened.id}
          draftKey={opened.qualifiedId}
          api={api}
          reloadKey={inbox.version}
          width={width - rail}
          height={height - 3}
          onSent={() => inbox.markSeen(opened.qualifiedId, new Date().toISOString())}
          onBack={() => setOpened(null)}
        />
      </box>
    );
  }

  const rowNodes: React.ReactNode[] = [];
  let lastGroup: InboxGroupId | null = null;
  rows.forEach((row, index) => {
    if (row.group !== lastGroup) {
      lastGroup = row.group;
      const count = inbox.rows.filter((other) => other.group === row.group).length;
      rowNodes.push(<text key={`g:${row.group}`}><span fg={GROUP_COLOR[row.group]}>{` ${GROUP_LABEL.get(row.group) ?? row.group}`}</span><span fg={colors.dim}>{` · ${count}`}</span></text>);
    }
    const selected = index === at;
    rowNodes.push(
      <box key={row.qualifiedId} style={{ height: 1, flexDirection: "row" }} backgroundColor={selected ? colors.selection : colors.bg}
        onMouseDown={() => { setCursor(index); open(row); }}>
        <text>
          <span fg={selected ? colors.band : colors.dim}>{selected ? " ▎" : "  "}</span>
          <span fg={colors.accent}>{row.unread ? "● " : "  "}</span>
          <span fg={colors.cyan}>{`${truncate(row.shortKey, KEY_W).padEnd(KEY_W)} `}</span>
          <span fg={colors.text}>{`${truncate(row.id, ID_W).padEnd(ID_W)} `}</span>
          <span fg={row.unread ? colors.text : colors.dim}>{`${truncate(row.title, titleWidth).padEnd(titleWidth)} `}</span>
          <span fg={colors.dim}>{`${truncate(row.author ?? "review", AUTHOR_W).padEnd(AUTHOR_W)} `}</span>
          <span fg={colors.dim}>{`${ageOf(row.at, now).padStart(4)} `}</span>
          <span fg={row.openQuestions > 0 ? colors.orange : colors.dim}>{`${row.openQuestions > 0 ? `${row.openQuestions}?` : ""}`.padEnd(3)}</span>
          {row.stopped.length > 0 ? <span fg={colors.red}>{" Stopped"}</span> : row.holdsUp.length > 0 ? <span fg={colors.yellow}>{" Holds up"}</span> : null}
        </text>
      </box>,
    );
  });

  return (
    <box style={{ flexGrow: 1, flexDirection: "column", backgroundColor: colors.bg }}>
      <box style={{ height: 1, flexDirection: "row", backgroundColor: colors.panel }}>
        <text>
          <span fg={colors.band}>{" INBOX "}</span>
          <span fg={colors.dim}>{"project: "}</span>
          <span fg={colors.text}>{filterLabel(inbox)}</span>
          <span fg={colors.dim}>{` · ${waitingCount(inbox.rows)} waiting · p project · a all · ↵ open · u unread · Q quiet`}</span>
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
          {inbox.loaded && inbox.rows.length === 0 ? <text fg={colors.dim} content={` nothing from agents or waiting for review in ${filterLabel(inbox)}`} /> : null}
          {rowNodes}
          {quietHidden > 0 && !quietOpen ? <text fg={colors.dim} content={` Quiet · ${quietHidden} (Q shows)`} /> : null}
        </scrollbox>
      )}
      {inbox.skipped === null ? null : <text fg={colors.dim} content={` ${inbox.skipped}`} />}
    </box>
  );
};

/** Deep link `tk://inbox`. */
export const inboxRoute: RouteEntry = { kind: "inbox", path: ["inbox"], apply: (sink) => { sink.setView("inbox"); } };
