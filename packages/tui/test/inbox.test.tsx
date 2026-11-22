import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { startDaemon, type DaemonHandle } from "@tasks/daemon";
import { recordWorkspace } from "@tasks/surface";
import { waitForFramePredicate, waitForFrameText } from "./wait.js";
import { App } from "../src/app/App.js";
import { daemonInboxSource, type InboxSource } from "../src/inbox.js";
import { openTuiStore } from "../src/store.js";
import { cleanupFixtures, scratchDir, tk } from "./fixtures.js";

/**
 * The message Inbox against a real daemon and two real temp projects (tasks-zxmw): the groups, the project
 * filter, a thread's question cards answered with one Send (the answer reaches `tk deliveries --session`),
 * skip and Other, the read marks, a ready-to-review row, a live event, and the task view's Messages tab.
 * TK_STATE_DIR (registry) and TK_RUNTIME_DIR come from the test preload; the daemon gets its own socket.
 */

let handle: DaemonHandle | undefined;
let previousState: string | undefined;
const sources: InboxSource[] = [];

beforeEach(async () => {
  // A registry of its own per test: projects of earlier tests (their dirs are gone) would show up as skipped.
  previousState = process.env["TK_STATE_DIR"];
  process.env["TK_STATE_DIR"] = scratchDir("tk-inbox-state-");
  process.env["TKD_SOCKET"] = join(tmpdir(), `tkd-inbox-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`);
  handle = await startDaemon({ idleMs: 0 });
});
afterEach(async () => {
  for (const source of sources.splice(0)) source.close();
  await handle?.stop();
  delete process.env["TKD_SOCKET"];
  if (previousState === undefined) delete process.env["TK_STATE_DIR"];
  else process.env["TK_STATE_DIR"] = previousState;
  cleanupFixtures();
});

/** A named tk project (short key = `name`), registered. */
const project = async (name: string): Promise<string> => {
  const root = join(scratchDir("tk-inbox-"), name);
  mkdirSync(root);
  tk(root, "init");
  await recordWorkspace(root);
  return root;
};

const create = (root: string, title: string): string => (JSON.parse(tk(root, "create", title)) as { id: string }).id;

const QUESTION = [
  "Pick the road.",
  "",
  ":::question",
  "Which way do we go?",
  "- [ ] Left — the short path",
  "- [ ] Right",
  "Recommended: Right",
  "Stopped: cannot continue without it",
  ":::",
].join("\n");

const MULTI = [
  "Two things.",
  "",
  ":::question-multi",
  "Which checks?",
  "- [ ] Lint",
  "- [ ] Types",
  ":::",
  "",
  ":::question-text",
  "Anything else?",
  ":::",
].join("\n");

const ask = (root: string, id: string, body: string, session: string): void => { tk(root, "ask", id, body, "--session", session); };

/** `tk deliveries --session` runs async: the daemon lives in this process, so a blocking spawn would starve it. */
const deliveries = async (root: string, session: string): Promise<{ items: readonly { kind: string; task: string; answer?: { questions: readonly { key: string; answer: unknown }[]; note?: string | null } }[] }> => {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "../../cli/src/tk.ts"), "-C", root, "deliveries", "--session", session, "--json"], { stdout: "pipe", stderr: "pipe" });
  const text = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) throw new Error(`tk deliveries failed: ${await new Response(child.stderr).text()}`);
  return JSON.parse(text) as never;
};

/** What the agent received for each answered question: `{ q1: ["Right"] }`. */
const answeredOf = (item: { answer?: { questions: readonly { key: string; answer: unknown }[] } }): Record<string, unknown> =>
  Object.fromEntries((item.answer?.questions ?? []).filter((q) => q.answer !== null).map((q) => [q.key, q.answer]));

const mount = async (root: string) => {
  const store = await openTuiStore(root);
  const source = daemonInboxSource();
  sources.push(source);
  const setup = await testRender(<App store={store} inboxSource={source} actor="tester" onQuit={() => {}} />, { width: 120, height: 40, useThread: false });
  return { store, setup, done: async () => { setup.renderer.destroy(); await store.close(); } };
};

/** One key, then a frame (the renderer needs it before the next key). */
const press = async (setup: { mockInput: { pressKey: (key: string) => unknown } }, ...keys: string[]): Promise<void> => {
  for (const key of keys) { await setup.mockInput.pressKey(key); await Bun.sleep(120); }
};

describe("tui message inbox", () => {
  test("groups tasks from two projects like the web: Stopped, Waiting, New, Ready to review; rows carry project, id, title, author, marks", async () => {
    const alpha = await project("alpha");
    const beta = await project("beta");
    const stopped = create(alpha, "alpha blocked task");
    ask(alpha, stopped, QUESTION, "sess-alpha");
    const waiting = create(beta, "beta asking task");
    ask(beta, waiting, MULTI, "sess-beta");
    const fyi = create(beta, "beta fyi task");
    tk(beta, "say", fyi, "Heads up: done with the spike.", "--session", "sess-beta");
    const review = create(beta, "beta review task");
    tk(beta, "update", review, "--status", "ready-to-review");
    create(alpha, "alpha plain task");
    const outside = scratchDir("tk-inbox-outside-");
    const { setup, done } = await mount(outside);
    try {
      await press(setup, "5");
      const frame = await waitForFramePredicate(setup, (value) => value.includes("beta review task") && value.includes("alpha blocked task") && value.includes("beta fyi task"));
      expect(frame).toContain("project: all projects");
      for (const label of ["Stopped on you", "Waiting on you", "New since you looked", "Ready to review"]) expect(frame).toContain(label);
      expect(frame.indexOf("Stopped on you")).toBeLessThan(frame.indexOf("Waiting on you"));
      expect(frame.indexOf("Waiting on you")).toBeLessThan(frame.indexOf("New since you looked"));
      expect(frame.indexOf("New since you looked")).toBeLessThan(frame.indexOf("Ready to review"));
      expect(frame).not.toContain("alpha plain task"); // no message, not in review: no row
      const stoppedRow = frame.split("\n").find((line) => line.includes("alpha blocked task")) ?? "";
      expect(stoppedRow).toContain("alpha");
      expect(stoppedRow).toContain(stopped);
      expect(stoppedRow).toContain("1?");
      expect(stoppedRow).toContain("Stopped");
      expect(stoppedRow).toContain("●"); // unread
      const waitingRow = frame.split("\n").find((line) => line.includes("beta asking task")) ?? "";
      expect(waitingRow).toContain("2?");
    } finally { await done(); }
  });

  test("started inside a project the filter starts on it; p picks, a goes back to all", async () => {
    const alpha = await project("alpha");
    const beta = await project("beta");
    ask(alpha, create(alpha, "alpha asking"), QUESTION, "s1");
    ask(beta, create(beta, "beta asking"), QUESTION, "s2");
    const { setup, done } = await mount(alpha);
    try {
      await press(setup, "5");
      const first = await waitForFramePredicate(setup, (value) => value.includes("alpha asking"));
      expect(first).toContain("project: alpha");
      expect(first).not.toContain("beta asking");
      await press(setup, "a");
      const all = await waitForFramePredicate(setup, (value) => value.includes("beta asking") && value.includes("alpha asking"));
      expect(all).toContain("project: all projects");
      await press(setup, "p");
      const picker = await waitForFrameText(setup, "╭");
      expect(picker).toContain("all projects");
      await press(setup, "j", "j");
      await waitForFrameText(setup, "▎ ");
      await press(setup, "\r");
      await waitForFramePredicate(setup, (value) => value.includes("project: ") && !value.includes("project: all projects"));
    } finally { await done(); }
  });

  test("a card answered and Sent makes one reply: tk deliveries --session lists the answer; the row moves to Sent", async () => {
    const alpha = await project("alpha");
    const id = create(alpha, "road task");
    ask(alpha, id, QUESTION, "sess-road");
    const { setup, done } = await mount(alpha);
    try {
      await press(setup, "5");
      await waitForFrameText(setup, "road task");
      await press(setup, "\r");
      const thread = await waitForFrameText(setup, "Which way do we go?");
      expect(thread).toContain("THREAD");
      expect(thread).toContain("Pick the road.");
      expect(thread).toContain("Question");
      expect(thread).toContain("Stopped: cannot continue without it");
      expect(thread).toContain("( ) Left — the short path");
      expect(thread).toContain("( ) Right");
      expect(thread).toContain("Recommended");
      expect(thread).toContain("Other…");
      expect(thread).toContain("S send 0 replies");
      if (process.env["TK_TEST_PRINT"] !== undefined) console.log(thread);
      await press(setup, "j", " "); // Right
      await waitForFrameText(setup, "(●) Right");
      await press(setup, "n"); // the card's note
      await waitForFrameText(setup, "note> ");
      await setup.mockInput.typeText("because it is faster");
      await Bun.sleep(150);
      await press(setup, "\r");
      await waitForFrameText(setup, "note: because it is faster");
      await waitForFrameText(setup, "S send 1 reply");
      await press(setup, "S");
      await waitForFrameText(setup, "sent to the agent");
      const out = await deliveries(alpha, "sess-road");
      const answers = out.items.filter((item) => item.kind === "answer");
      expect(answers).toHaveLength(1);
      expect(answers[0]!.task).toBe(id);
      expect(answeredOf(answers[0]!)).toEqual({ q1: ["Right"] });
      expect(answers[0]!.answer?.note).toContain("Q1 note: because it is faster");
      // Back to the list: the row is in Sent now (live) and the marks say it was read.
      await press(setup, "\u001b");
      const list = await waitForFramePredicate(setup, (value) => value.includes("Sent") && value.includes("road task"));
      expect(list).not.toContain("Stopped on you");
    } finally { await done(); }
  });

  test("skip leaves a card out and Other sends free text, with a multi pick and a text question in one reply", async () => {
    const alpha = await project("alpha");
    const id = create(alpha, "multi task");
    ask(alpha, id, MULTI, "sess-multi");
    const { setup, done } = await mount(alpha);
    try {
      await press(setup, "5");
      await waitForFrameText(setup, "multi task");
      await press(setup, "\r");
      const thread = await waitForFrameText(setup, "Which checks?");
      expect(thread).toContain("[ ] Lint");
      expect(thread).toContain("answer: (o to type)");
      await press(setup, " "); // Lint
      await press(setup, "j", "j"); // Other of card 1
      await press(setup, "\r"); // types Other
      await waitForFrameText(setup, "other> ");
      await setup.mockInput.typeText("also docs");
      await Bun.sleep(150);
      await press(setup, "\r");
      await waitForFrameText(setup, "Other: also docs");
      await press(setup, "J"); // the text card
      await press(setup, "s"); // skip it
      await waitForFrameText(setup, "Skipped");
      await press(setup, "S");
      await waitForFrameText(setup, "sent to the agent");
      const out = (await deliveries(alpha, "sess-multi")).items.filter((item) => item.kind === "answer");
      expect(out).toHaveLength(1);
      expect(answeredOf(out[0]!)).toEqual({ q1: ["Lint"] });
      expect(out[0]!.answer?.note).toContain("Q1 other: also docs");
    } finally { await done(); }
  });

  test("Accept recommended picks the Recommended choice; a ready-to-review row opens the task view", async () => {
    const alpha = await project("alpha");
    const id = create(alpha, "rec task");
    ask(alpha, id, QUESTION, "sess-rec");
    const review = create(alpha, "review me");
    tk(alpha, "update", review, "--status", "ready-to-review");
    const { setup, done } = await mount(alpha);
    try {
      await press(setup, "5");
      await waitForFramePredicate(setup, (value) => value.includes("rec task") && value.includes("review me"));
      await press(setup, "\r"); // the Stopped row (first)
      await waitForFrameText(setup, "Which way do we go?");
      await press(setup, "r");
      await waitForFrameText(setup, "(●) Right");
      await press(setup, "\u001b");
      await waitForFrameText(setup, "INBOX");
      await press(setup, "j", "\r"); // the review row
      await waitForFramePredicate(setup, (value) => value.includes("EVIDENCE") && value.includes("review me"));
    } finally { await done(); }
  });

  test("a live message from another project adds its row", async () => {
    const alpha = await project("alpha");
    const beta = await project("beta");
    const first = create(alpha, "alpha asking");
    ask(alpha, first, QUESTION, "s1");
    const later = create(beta, "beta later");
    const { setup, done } = await mount(alpha);
    try {
      await press(setup, "5");
      await waitForFrameText(setup, "INBOX");
      await press(setup, "a");
      await waitForFrameText(setup, "alpha asking");
      ask(beta, later, QUESTION, "s2");
      const frame = await waitForFrameText(setup, "beta later", 20000);
      expect(frame).toContain("project: all projects");
    } finally { await done(); }
  });

  test("the task view has a Messages tab with the same cards, answered with one Send", async () => {
    const alpha = await project("alpha");
    const id = create(alpha, "tab task");
    ask(alpha, id, QUESTION, "sess-tab");
    const { setup, done } = await mount(alpha);
    try {
      await waitForFrameText(setup, "tab task");
      await press(setup, "t");
      await waitForFrameText(setup, "MESSAGES");
      await press(setup, "\t", "\t", "\t"); // Evidence → Diff → Comments → Messages
      const frame = await waitForFrameText(setup, "Which way do we go?");
      expect(frame).toContain("( ) Left — the short path");
      await press(setup, "r", "S");
      await waitForFrameText(setup, "sent to the agent");
      const out = (await deliveries(alpha, "sess-tab")).items.filter((item) => item.kind === "answer");
      expect(out).toHaveLength(1);
      expect(answeredOf(out[0]!)).toEqual({ q1: ["Right"] });
    } finally { await done(); }
  });

  test("without a daemon source the view says so", async () => {
    const root = scratchDir("tk-inbox-nosource-");
    const store = await openTuiStore(root);
    const setup = await testRender(<App store={store} actor="tester" onQuit={() => {}} />, { width: 110, height: 20, useThread: false });
    try {
      await press(setup, "5");
      await waitForFrameText(setup, "inbox needs the tk daemon");
    } finally { setup.renderer.destroy(); await store.close(); }
  });
});
