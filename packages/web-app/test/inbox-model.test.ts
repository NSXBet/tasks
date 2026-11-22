import { buildMessageInbox, INBOX_GROUPS, messageGroup } from "@tasks/surface/inbox";
import { describe, expect, it } from "vitest";
import { EMPTY_DRAFT, acceptRecommended, answerPayload, draftStatus, pickChoice, recommendedLabels, recommendedText, replyLines, splitBody, typeOther, type InboxMessage, type InboxQuestion } from "../src/features/inbox/model";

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

describe("message bodies", () => {
  it("splits markdown and question blocks in order; blocks in code fences stay prose; an unclosed block runs to the end", () => {
    const body = ["Intro", "", ":::question", "Which?", "- [ ] A", ":::", "Between", "```", ":::question", "not a block", "```", ":::question-text", "Why?"].join("\n");
    expect(splitBody(body)).toEqual([
      { kind: "markdown", text: "Intro" },
      { kind: "question", index: 0 },
      { kind: "markdown", text: "Between\n```\n:::question\nnot a block\n```" },
      { kind: "question", index: 1 },
    ]);
  });
});

describe("cards: picks, Other, Skip, Accept recommended", () => {
  const single = q({ key: "q1", recommended: "Right" });
  const multi = q({ key: "q2", kind: "multi", choices: [{ label: "A" }, { label: "B" }, { label: "C" }], recommended: "A and C" });
  const text = { key: "q3", kind: "text", prompt: "Why?", recommended: "Because" } as InboxQuestion;

  it("reads the Recommended line as labels, or as an answer of its own", () => {
    expect(recommendedLabels(single)).toEqual(["Right"]);
    expect(recommendedLabels(multi)).toEqual(["A", "C"]);
    expect(recommendedText(q({ key: "q4", recommended: "Neither, wait" }))).toBe("Neither, wait");
    expect(recommendedText(single)).toBeNull();
  });

  it("a radio replaces, a checkbox toggles, Other on a single question replaces the pick, a pick takes back a Skip", () => {
    let draft = pickChoice(single, { ...EMPTY_DRAFT, skipped: true }, "Left", true);
    expect(draft).toMatchObject({ picks: ["Left"], skipped: false });
    draft = pickChoice(single, draft, "Right", true);
    expect(draft.picks).toEqual(["Right"]);
    draft = typeOther(single, draft, "Up");
    expect(draft).toMatchObject({ picks: [], other: "Up" });
    let many = pickChoice(multi, EMPTY_DRAFT, "A", true);
    many = pickChoice(multi, many, "B", true);
    many = pickChoice(multi, many, "A", false);
    expect(many.picks).toEqual(["B"]);
    expect(draftStatus(EMPTY_DRAFT)).toBe("open");
    expect(draftStatus(many)).toBe("answered");
    expect(draftStatus({ ...EMPTY_DRAFT, skipped: true })).toBe("skipped");
  });

  it("Accept recommended picks the named labels, or fills the text", () => {
    expect(acceptRecommended(multi, EMPTY_DRAFT).picks).toEqual(["A", "C"]);
    expect(acceptRecommended(text, EMPTY_DRAFT).other).toBe("Because");
  });
});

describe("the one Send: message.answer payload", () => {
  const questions = [q({ key: "q1" }), q({ key: "q2", kind: "multi", choices: [{ label: "A" }, { label: "B" }] }), { key: "q3", kind: "text", prompt: "Why?" } as InboxQuestion, q({ key: "q4" })];
  const msg = { thread: "m-9", questions, unanswered: ["q1", "q2", "q3", "q4"] };

  it("carries every answered card and the note; skipped and untouched cards stay out", () => {
    const payload = answerPayload("tk-1", msg, {
      q1: { ...EMPTY_DRAFT, picks: ["Right"] },
      q2: { ...EMPTY_DRAFT, picks: ["A", "B"], other: "and maybe C", note: "B first" },
      q3: { ...EMPTY_DRAFT, other: "  because  " },
      q4: { ...EMPTY_DRAFT, skipped: true },
    }, "Thanks");
    expect(payload).toEqual({
      id: "tk-1",
      thread: "m-9",
      answers: { q1: ["Right"], q2: ["A", "B"], q3: "because" },
      note: "Thanks\n\nQ2 note: B first\n\nQ2 other: and maybe C",
    });
  });

  it("Other words alone answer a choice question as text; a note alone is a reply; nothing is null", () => {
    expect(answerPayload("tk-1", msg, { q1: { ...EMPTY_DRAFT, other: "Up" } }, "")).toEqual({ id: "tk-1", thread: "m-9", answers: { q1: "Up" } });
    expect(answerPayload("tk-1", msg, {}, "just a note")).toEqual({ id: "tk-1", thread: "m-9", note: "just a note" });
    expect(answerPayload("tk-1", msg, { q1: { ...EMPTY_DRAFT, skipped: true } }, "  ")).toBeNull();
  });

  it("never answers a question an earlier reply already answered", () => {
    expect(answerPayload("tk-1", { ...msg, unanswered: ["q2"] }, { q1: { ...EMPTY_DRAFT, picks: ["Left"] } }, "")).toBeNull();
  });

  it("renders a sent reply's lines as the agent received them", () => {
    expect(replyLines(questions, { commentId: "c", author: "yuri", at: "", answers: { q1: ["Left"], q2: "C", q3: "because" } })).toEqual([
      { key: "q1", prompt: "Prompt q1", answer: "Left" },
      { key: "q2", prompt: "Prompt q2", answer: "Other: C" },
      { key: "q3", prompt: "Why?", answer: "because" },
    ]);
  });
});
