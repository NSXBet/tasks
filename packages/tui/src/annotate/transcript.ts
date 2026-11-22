/**
 * An agent's last reply, read from its own transcript (plannotator-tui
 * `crates/plannotator-tui-hosts`, Claude Code first). Other hosts plug in by
 * implementing {@link TranscriptHost}; nothing outside this file knows what a
 * Claude Code transcript looks like.
 *
 * Claude Code: `<config dir>/projects/<slug>/<session>.jsonl`, `slug` being
 * the project's absolute path with every byte outside `[A-Za-z0-9-]` as `-`.
 * One JSON object per line; an assistant message's text arrives as one or more
 * lines (streamed chunks, interleaved with tool calls) sharing `message.id`.
 * Skipped like Plannotator: progress / system / snapshot / queue / attachment
 * lines, sidechains (sub-agents) and hidden entries. A rewound branch is not
 * walked: the newest assistant text in file order is the reply.
 */
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** One assistant reply: its stable id (the first line's uuid) and text. */
export interface Reply {
  readonly host: string;
  readonly session: string;
  /** The message uuid used in the thread path `tk:reply:<session>:<uuid>`. */
  readonly uuid: string;
  readonly text: string;
  readonly at: string | null;
}

/** A session in the picker. */
export interface SessionChoice {
  readonly session: string;
  readonly modifiedMs: number;
  /** The reply's first words. */
  readonly preview: string;
  readonly reply: Reply;
}

export interface TranscriptHost {
  readonly name: string;
  /** The newest reply of `session` (searching the `dirs` projects first, then every project), or null. */
  readonly lastReply: (session: string, dirs: readonly string[]) => Promise<Reply | null>;
  /** The `limit` newest sessions of the `dirs` projects (the workspace and its task worktrees) that hold a reply, newest first. */
  readonly recent: (dirs: readonly string[], limit: number) => Promise<readonly SessionChoice[]>;
}

/** Session ids become file names and thread paths: letters, digits, `-`, `_`. */
export const validSessionId = (value: string): boolean => /^[A-Za-z0-9_-]{1,128}$/.test(value);

const SKIPPED = new Set(["progress", "system", "file-history-snapshot", "file-history-delta", "queue-operation", "attachment"]);

const record = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** The newest assistant reply in a Claude Code transcript's text, or null. Lenient: unparsable lines are skipped. */
export const lastReplyOf = (jsonl: string, session: string): Reply | null => {
  let found: { id: string; uuid: string; text: string[]; at: string | null } | null = null;
  for (const line of jsonl.split("\n")) {
    if (line.trim() === "") continue;
    let entry: Record<string, unknown> | null;
    try { entry = record(JSON.parse(line)); } catch { continue; }
    if (entry === null) continue;
    const type = typeof entry["type"] === "string" ? entry["type"] : "";
    if (SKIPPED.has(type) || entry["isSidechain"] === true) continue;
    const visibility = typeof entry["visibility"] === "string" ? entry["visibility"].trim().toLowerCase() : "";
    if (visibility === "llm_only" || visibility === "assistant_only" || visibility === "hidden") continue;
    const message = record(entry["message"]);
    const role = type === "user" || type === "assistant" ? type : typeof message?.["role"] === "string" ? message["role"] : null;
    if (role !== "assistant" || message === null) {
      continue;
    }
    const content = message["content"];
    const texts = typeof content === "string" ? [content] : Array.isArray(content)
      ? content.flatMap((block) => { const b = record(block); return b !== null && b["type"] === "text" && typeof b["text"] === "string" ? [b["text"]] : []; })
      : [];
    const text = texts.filter((part) => part.trim() !== "");
    if (text.length === 0) continue;
    const uuid = typeof entry["uuid"] === "string" ? entry["uuid"] : "";
    const id = typeof message["id"] === "string" ? message["id"] : uuid;
    const at = typeof entry["timestamp"] === "string" ? entry["timestamp"] : null;
    if (found !== null && id !== "" && found.id === id) found.text.push(...text);
    else found = { id, uuid, text, at };
  }
  if (found === null || found.uuid === "") return null;
  return { host: "claude-code", session, uuid: found.uuid, text: found.text.join("\n\n"), at: found.at };
};

/** Claude Code's project directory name for a working directory. */
export const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9-]/g, "-");

const TAIL_BYTES = 4 * 1024 * 1024;

/** The file's last `TAIL_BYTES` (the whole file when smaller); a cut first line is dropped by the lenient parser. */
const readTail = async (path: string): Promise<string> => {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
};

const isFile = async (path: string): Promise<boolean> => { try { return (await stat(path)).isFile(); } catch { return false; } };

const preview = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, 100);

/** Claude Code's transcripts under `configDir` (default `$CLAUDE_CONFIG_DIR` or `~/.claude`). */
export const claudeCodeHost = (configDir: string = process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude")): TranscriptHost => {
  const projects = join(configDir, "projects");
  const transcriptOf = async (session: string, dirs: readonly string[]): Promise<string | null> => {
    if (!validSessionId(session)) return null;
    for (const cwd of dirs) {
      const own = join(projects, claudeProjectSlug(cwd), `${session}.jsonl`);
      if (await isFile(own)) return own;
    }
    let all: string[] = [];
    try { all = (await readdir(projects)).sort(); } catch { return null; }
    for (const dir of all) {
      const path = join(projects, dir, `${session}.jsonl`);
      if (await isFile(path)) return path;
    }
    return null;
  };
  return {
    name: "claude-code",
    lastReply: async (session, dirs) => {
      const path = await transcriptOf(session, dirs);
      if (path === null) return null;
      const reply = lastReplyOf(await readTail(path), session);
      if (reply !== null) return reply;
      // The tail held none (a huge tool-output tail): read it all.
      return lastReplyOf(await Bun.file(path).text(), session);
    },
    recent: async (dirs, limit) => {
      const slugs = [...new Set(dirs.map(claudeProjectSlug))];
      const files = (await Promise.all(slugs.map(async (slug) => {
        const dir = join(projects, slug);
        let names: string[] = [];
        try { names = (await readdir(dir)).filter((name) => name.endsWith(".jsonl")); } catch { return []; }
        return Promise.all(names.map(async (name) => {
          try { return { dir, session: name.slice(0, -".jsonl".length), modifiedMs: (await stat(join(dir, name))).mtimeMs }; } catch { return null; }
        }));
      }))).flat().filter((file): file is { dir: string; session: string; modifiedMs: number } => file !== null && validSessionId(file.session));
      files.sort((left, right) => right.modifiedMs - left.modifiedMs);
      const out: SessionChoice[] = [];
      for (const file of files) {
        if (out.length >= limit) break;
        const reply = lastReplyOf(await readTail(join(file.dir, `${file.session}.jsonl`)), file.session);
        if (reply !== null) out.push({ session: file.session, modifiedMs: file.modifiedMs, preview: preview(reply.text), reply });
      }
      return out;
    },
  };
};

/** The hosts known to the TUI; the first is the default. */
export const transcriptHosts = (): readonly TranscriptHost[] => [claudeCodeHost()];
