import { buildMessageInbox, INBOX_GROUPS, messageGroup } from "@tasks/surface/inbox";
import { describe, expect, it } from "vitest";
import type { InboxMessage, InboxQuestion } from "../src/features/inbox/model";

const q = (over: Partial<InboxQuestion> & { key: string }): InboxQuestion => ({ kind: "single", prompt: `Prompt ${over.key}`, choices: [{ label: "Left" }, { label: "Right" }], ...over }) as InboxQuestion;

const message = (over: Partial<InboxMessage> & { id?: string; title?: string; status?: string; updatedAt?: string } = {}) => ({
  task: over.id ?? "tk-1",
  id: over.id ?? "tk-1",
  title: over.title ?? "A task",
  status: over.status ?? "in_progress",
  thread: over.thread ?? "m-1",
  from: "agent" as const,
  author: over.author ?? "claude",
  session: over.session ?? "s-1",
  at: over.at ?? "2026-11-21T10:00:00.000Z",
  updatedAt: over.updatedAt ?? over.at ?? "2026-11-21T10:00:00.000Z",
  body: over.body ?? "hi",
  attachments: [],
  questions: over.questions ?? [],
  replies: over.replies ?? [],
  state: over.state ?? "open",
  unanswered: over.unanswered ?? (over.questions ?? []).map((question) => question.key),
});

const env = <T,>(entries: Record<string, readonly T[]>) => ({
  workspaces: Object.entries(entries).map(([key, value]) => ({ key, path: `/w/${key}`, value })),
  skipped: [],
});

describe("Inbox grouping (@tasks/surface/inbox, shared with the TUI)", () => {
  it("orders the groups as Plannotator does, with Ready to review after New", () => {
    expect(INBOX_GROUPS.map((group) => group.id)).toEqual(["stopped", "holding", "waiting", "new", "review", "sent", "quiet"]);
  });

  it("a Stopped question stops; Holds up holds; other questions wait; a plain message is new until read, then quiet; answered is sent", () => {
    expect(messageGroup([message({ questions: [q({ key: "q1" }), q({ key: "q2", stopped: "cannot pick" })] })], false)).toBe("stopped");
    expect(messageGroup([message({ questions: [q({ key: "q1", holdsUp: "the deploy" })] })], false)).toBe("holding");
    expect(messageGroup([message({ questions: [q({ key: "q1" })] })], false)).toBe("waiting");
    expect(messageGroup([message({ body: "FYI" })], true)).toBe("new");
    expect(messageGroup([message({ body: "FYI" })], false)).toBe("quiet");
    expect(messageGroup([message({ state: "answered", questions: [q({ key: "q1", stopped: "x" })], unanswered: [] })], true)).toBe("sent");
    // A Stopped question already answered no longer stops.
    expect(messageGroup([message({ questions: [q({ key: "q1", stopped: "x" }), q({ key: "q2" })], unanswered: ["q2"] })], false)).toBe("waiting");
  });

  it("one row per task across projects, grouped and newest first; review tasks get their own group unless a question is open", () => {
    const messages = env({
      "alpha-111111": [
        message({ id: "a-1", title: "Stops", questions: [q({ key: "q1", stopped: "blocked" }), q({ key: "q2" })], at: "2026-11-21T09:00:00.000Z" }),
        message({ id: "a-2", title: "Says", body: "done", thread: "m-2", at: "2026-11-21T11:00:00.000Z" }),
      ],
      "beta-222222": [message({ id: "b-1", title: "Waits", questions: [q({ key: "q1" })], at: "2026-11-21T12:00:00.000Z" })],
    });
    const reviews = env({
      "alpha-111111": [{ id: "a-3", title: "Review me", status: "ready-to-review", updatedAt: "2026-11-21T08:00:00.000Z" }],
      "beta-222222": [{ id: "b-1", title: "Waits", status: "ready-to-review", updatedAt: "2026-11-21T07:00:00.000Z" }],
    });
    const { rows } = buildMessageInbox(messages, reviews);
    expect(rows.map((row) => [row.qualifiedId, row.group])).toEqual([
      ["alpha-111111:a-1", "stopped"],
      ["beta-222222:b-1", "waiting"],
      ["alpha-111111:a-2", "new"],
      ["alpha-111111:a-3", "review"],
    ]);
    const first = rows[0]!;
    expect(first).toMatchObject({ shortKey: "alpha", id: "a-1", title: "Stops", author: "claude", openQuestions: 2, unread: true, stopped: ["blocked"] });
    expect(rows.find((row) => row.id === "a-3")!.author).toBeNull();
  });

  it("read markers clear the unread dot and move a read plain message to Quiet; a newer message makes it unread again", () => {
    const messages = env({ "alpha-111111": [message({ id: "a-2", body: "done", at: "2026-11-21T11:00:00.000Z" })] });
    const read = buildMessageInbox(messages, null, { "alpha-111111:a-2": "2026-11-21T11:05:00.000Z" }).rows[0]!;
    expect(read).toMatchObject({ group: "quiet", unread: false });
    const older = buildMessageInbox(messages, null, { "alpha-111111:a-2": "2026-11-21T10:00:00.000Z" }).rows[0]!;
    expect(older).toMatchObject({ group: "new", unread: true });
  });

  it("the filter narrows to one project (rows and skipped)", () => {
    const messages = { ...env({ "alpha-111111": [message({ id: "a-1" })], "beta-222222": [message({ id: "b-1" })] }), skipped: [{ key: "gamma-333333", path: "/w/g", error: { kind: "root_invalid", message: "gone" } }] };
    const narrowed = buildMessageInbox(messages, null, {}, "beta-222222");
    expect(narrowed.rows.map((row) => row.qualifiedId)).toEqual(["beta-222222:b-1"]);
    expect(narrowed.skipped).toEqual([]);
    expect(buildMessageInbox(messages, null).skipped).toHaveLength(1);
  });
});
