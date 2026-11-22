import { describe, expect, test } from "bun:test";
import { EMPTY_DRAFT, acceptRecommended, ageOf, answerPayload, draftStatus, pickChoice, recommendedLabels, recommendedText, replyLines, splitBody, toggleSkip, typeOther, type MessageQuestion } from "../src/index";

/** The answer-draft model shared by the web Inbox and the TUI (moved here from both front ends' tests). */
const q = (over: Partial<MessageQuestion> & { key: string }): MessageQuestion => ({ kind: "single", prompt: `Prompt ${over.key}`, choices: [{ label: "Left" }, { label: "Right" }], ...over }) as MessageQuestion;

describe("message bodies", () => {
  test("splits markdown and question blocks in order; blocks in code fences stay prose; an unclosed block runs to the end", () => {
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
  const text = { key: "q3", kind: "text", prompt: "Why?", recommended: "Because" } as MessageQuestion;

  test("reads the Recommended line as labels, or as an answer of its own", () => {
    expect(recommendedLabels(single)).toEqual(["Right"]);
    expect(recommendedLabels(multi)).toEqual(["A", "C"]);
    expect(recommendedText(q({ key: "q4", recommended: "Neither, wait" }))).toBe("Neither, wait");
    expect(recommendedText(single)).toBeNull();
  });

  test("a radio replaces, a checkbox toggles, Other on a single question replaces the pick, a pick takes back a Skip", () => {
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

  test("Accept recommended picks the named labels, or fills the text", () => {
    expect(acceptRecommended(multi, EMPTY_DRAFT).picks).toEqual(["A", "C"]);
    expect(acceptRecommended(text, EMPTY_DRAFT).other).toBe("Because");
  });
});

describe("the one Send: message.answer payload", () => {
  const questions = [q({ key: "q1" }), q({ key: "q2", kind: "multi", choices: [{ label: "A" }, { label: "B" }] }), { key: "q3", kind: "text", prompt: "Why?" } as MessageQuestion, q({ key: "q4" })];
  const msg = { thread: "m-9", questions, unanswered: ["q1", "q2", "q3", "q4"] };

  test("carries every answered card and the note; skipped and untouched cards stay out", () => {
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

  test("Other words alone answer a choice question as text; a note alone is a reply; nothing is null", () => {
    expect(answerPayload("tk-1", msg, { q1: { ...EMPTY_DRAFT, other: "Up" } }, "")).toEqual({ id: "tk-1", thread: "m-9", answers: { q1: "Up" } });
    expect(answerPayload("tk-1", msg, {}, "just a note")).toEqual({ id: "tk-1", thread: "m-9", note: "just a note" });
    expect(answerPayload("tk-1", msg, { q1: { ...EMPTY_DRAFT, skipped: true } }, "  ")).toBeNull();
  });

  test("never answers a question an earlier reply already answered", () => {
    expect(answerPayload("tk-1", { ...msg, unanswered: ["q2"] }, { q1: { ...EMPTY_DRAFT, picks: ["Left"] } }, "")).toBeNull();
  });

  test("renders a sent reply's lines as the agent received them", () => {
    expect(replyLines(questions, { commentId: "c", author: "yuri", at: "", answers: { q1: ["Left"], q2: "C", q3: "because" } })).toEqual([
      { key: "q1", prompt: "Prompt q1", answer: "Left" },
      { key: "q2", prompt: "Prompt q2", answer: "Other: C" },
      { key: "q3", prompt: "Why?", answer: "because" },
    ]);
  });
});

describe("TUI-shaped drafts", () => {
  const single = q({ key: "q1", recommended: "Right" });
  const multi = q({ key: "q2", kind: "multi", choices: [{ label: "Lint" }, { label: "Types" }], recommended: "Lint and Types" });
  const text = { key: "q3", kind: "text", prompt: "Anything else?" } as MessageQuestion;
  const message = { thread: "m-1", questions: [single, multi, text], unanswered: ["q1", "q2", "q3"] };

  test("answerPayload folds card notes and Other words into one note, leaves skipped cards out", () => {
    const drafts = {
      q1: { ...pickChoice(single, EMPTY_DRAFT, "Left", true), note: "short is fine" },
      q2: typeOther(multi, pickChoice(multi, EMPTY_DRAFT, "Lint", true), "docs"),
      q3: toggleSkip(typeOther(text, EMPTY_DRAFT, "x")),
    };
    expect(answerPayload("tk-1", message, drafts, "thanks")).toEqual({ id: "tk-1", thread: "m-1", answers: { q1: ["Left"], q2: ["Lint"] }, note: "thanks\n\nQ1 note: short is fine\n\nQ2 other: docs" });
    expect(answerPayload("tk-1", message, {}, "")).toBeNull();
  });

  test("Accept recommended picks the named labels (several on a multi question); Skip clears and toggles back", () => {
    expect(acceptRecommended(single, EMPTY_DRAFT).picks).toEqual(["Right"]);
    expect(acceptRecommended(multi, EMPTY_DRAFT).picks).toEqual(["Lint", "Types"]);
    const skipped = toggleSkip({ ...EMPTY_DRAFT, picks: ["Left"], other: "x" });
    expect(skipped).toMatchObject({ picks: [], other: "", skipped: true });
    expect(toggleSkip(skipped).skipped).toBe(false);
  });

  test("ageOf", () => {
    const now = Date.parse("2026-01-02T00:00:00.000Z");
    expect([ageOf(null, now), ageOf("2026-01-01T23:59:50.000Z", now), ageOf("2026-01-01T23:55:00.000Z", now), ageOf("2026-01-01T19:00:00.000Z", now), ageOf("2025-12-30T00:00:00.000Z", now)]).toEqual(["", "now", "5m", "5h", "3d"]);
  });
});
