import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { EMPTY_DRAFT, acceptRecommended, answerPayload, loadSeen, pickChoice, saveSeen, splitBody, stopsOf, toggleSkip, typeOther, type Message, type Question } from "../src/messages.js";

const single: Question = { key: "q1", kind: "single", prompt: "Which?", choices: [{ label: "Left" }, { label: "Right" }], recommended: "Right" };
const multi: Question = { key: "q2", kind: "multi", prompt: "Which checks?", choices: [{ label: "Lint" }, { label: "Types" }], recommended: "Lint and Types" };
const text: Question = { key: "q3", kind: "text", prompt: "Anything else?" };
const message: Message = { task: "tk-1", thread: "m-1", from: "agent", author: "a", session: "s", at: "2026-01-01T00:00:00.000Z", body: "", attachments: [], questions: [single, multi, text], replies: [], state: "open", unanswered: ["q1", "q2", "q3"] };

test("splitBody puts a question in place of its block and leaves fenced blocks as prose", () => {
  const segments = splitBody("intro\n\n:::question\nWhich?\n- [ ] A\n:::\n\n```\n:::question\n```\nafter");
  expect(segments.map((segment) => segment.kind)).toEqual(["markdown", "question", "markdown"]);
});

test("answerPayload folds card notes and Other words into one note, leaves skipped cards out", () => {
  const drafts = {
    q1: { ...pickChoice(single, EMPTY_DRAFT, "Left", true), note: "short is fine" },
    q2: typeOther(multi, pickChoice(multi, EMPTY_DRAFT, "Lint", true), "docs"),
    q3: toggleSkip(typeOther(text, EMPTY_DRAFT, "x")),
  };
  const payload = answerPayload("tk-1", message, drafts, "thanks");
  expect(payload).toEqual({ id: "tk-1", thread: "m-1", answers: { q1: ["Left"], q2: ["Lint"] }, note: "thanks\n\nQ1 note: short is fine\n\nQ2 other: docs" });
  expect(answerPayload("tk-1", message, {}, "")).toBeNull();
});

test("Accept recommended picks the named labels (several on a multi question)", () => {
  expect(acceptRecommended(single, EMPTY_DRAFT).picks).toEqual(["Right"]);
  expect(acceptRecommended(multi, EMPTY_DRAFT).picks).toEqual(["Lint", "Types"]);
});

test("stopsOf lists each open card's choices then its Other row; answered messages have none", () => {
  expect(stopsOf([message]).map((stop) => `${stop.key}:${stop.kind}`)).toEqual(["q1:choice", "q1:choice", "q1:other", "q2:choice", "q2:choice", "q2:other", "q3:other"]);
  expect(stopsOf([{ ...message, state: "answered", unanswered: [] }])).toEqual([]);
});

test("read markers round-trip through the state file; a missing or broken file reads as nothing seen", () => {
  const dir = mkdtempSync(join(tmpdir(), "tk-seen-"));
  try {
    const path = join(dir, "sub", "seen.json");
    expect(loadSeen(path)).toEqual({});
    saveSeen({ "alpha-1:tk-1": "2026-01-01T00:00:00.000Z" }, path);
    expect(loadSeen(path)).toEqual({ "alpha-1:tk-1": "2026-01-01T00:00:00.000Z" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
