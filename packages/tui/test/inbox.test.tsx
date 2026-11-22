import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { startDaemon, type DaemonHandle } from "@tasks/daemon";
import { recordWorkspace } from "@tasks/surface";
import { waitForFramePredicate, waitForFrameText, waitForFrameWithout } from "./wait.js";
import { App } from "../src/app/App.js";
import { daemonInboxSource, type InboxSource } from "../src/inbox.js";
import { openTuiStore } from "../src/store.js";
import { cleanupFixtures, scratchDir, tk } from "./fixtures.js";

/**
 * The Inbox view against a real daemon and two real temp projects: rows from
 * both, the project filter, Enter, and a live event. TK_STATE_DIR (registry)
 * and TK_RUNTIME_DIR come from the test preload; the daemon gets its own socket.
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

/** A named tk project (short key = `name`) holding one open task per title. */
const project = async (name: string, titles: readonly string[]): Promise<string> => {
  const root = join(scratchDir("tk-inbox-"), name);
  mkdirSync(root);
  tk(root, "init");
  for (const title of titles) tk(root, "create", title);
  await recordWorkspace(root);
  return root;
};

const mount = async (root: string) => {
  const store = await openTuiStore(root);
  const source = daemonInboxSource();
  sources.push(source);
  const setup = await testRender(<App store={store} inboxSource={source} actor="tester" onQuit={() => {}} />, { width: 110, height: 20, useThread: false });
  return { store, setup, done: async () => { setup.renderer.destroy(); await store.close(); } };
};

describe("tui inbox view", () => {
  test("outside any workspace: rows from two projects, all projects, newest first", async () => {
    const alpha = await project("alpha", ["alpha older"]);
    await Bun.sleep(1100); // updatedAt has second resolution
    const beta = await project("beta", ["beta newer"]);
    const closed = tk(alpha, "create", "alpha finished");
    tk(alpha, "close", (JSON.parse(closed) as { id: string }).id, "--reason", "done");
    const outside = scratchDir("tk-inbox-outside-"); // not registered
    const { setup, done } = await mount(outside);
    try {
      await setup.mockInput.pressKey("5");
      const frame = await waitForFramePredicate(setup, (value) => value.includes("alpha older") && value.includes("beta newer"));
      expect(frame).toContain("INBOX");
      expect(frame).toContain("project: all projects");
      expect(frame).not.toContain("alpha finished");
      expect(frame.indexOf("beta newer")).toBeLessThan(frame.indexOf("alpha older"));
      expect(frame).toMatch(/alpha\s+\S+\s+open/);
    } finally { await done(); }
  });

  test("started inside a workspace the filter starts on it; p picks a project, a goes back to all", async () => {
    const alpha = await project("alpha", ["alpha task"]);
    const beta = await project("beta", ["beta task"]);
    const { setup, done } = await mount(alpha);
    try {
      await setup.mockInput.pressKey("5");
            const first = await waitForFramePredicate(setup, (value) => value.includes("alpha task"));
      expect(first).toContain("project: alpha");
      expect(first).not.toContain("beta task");
      await setup.mockInput.pressKey("a");
      const all = await waitForFramePredicate(setup, (value) => value.includes("beta task") && value.includes("alpha task"));
      expect(all).toContain("project: all projects");
      await setup.mockInput.pressKey("p");
      const picker = await waitForFrameText(setup, "╭");
      expect(picker).toContain("all projects");
      expect(picker).toContain("/beta");
      // Registry order is most-recently-seen first: beta, alpha. Pick the first project entry.
      await setup.mockInput.pressKey("j");
      await waitForFrameText(setup, "▎ beta");
      await setup.mockInput.pressKey("\r");
      const picked = await waitForFramePredicate(setup, (value) => value.includes("project: beta") && value.includes("beta task"));
      expect(picked).not.toContain("alpha task");
    } finally { await done(); }
  });

  test("enter opens a task of this project; another project's task says how to open it", async () => {
    const alpha = await project("alpha", ["alpha task"]);
    await project("beta", ["beta task"]);
    const { setup, done } = await mount(alpha);
    try {
      await setup.mockInput.pressKey("5");
      await waitForFramePredicate(setup, (value) => value.includes("alpha task"));
      await setup.mockInput.pressKey("\r");
      await waitForFramePredicate(setup, (value) => value.includes("EVIDENCE"));
      await setup.mockInput.pressKey("\u001b"); // esc → list
      await waitForFrameWithout(setup, "INBOX");
      await setup.mockInput.pressKey("5");
      await waitForFrameText(setup, "INBOX");
      await setup.mockInput.pressKey("a");
      await waitForFramePredicate(setup, (value) => value.includes("beta task") && value.includes("alpha task"));
      // beta was registered last, so its row is first (newest registered write); fall through to whichever row is foreign.
      let frame = setup.captureCharFrame();
      const betaFirst = frame.indexOf("beta task") < frame.indexOf("alpha task");
      if (!betaFirst) await setup.mockInput.pressKey("j");
      await setup.mockInput.pressKey("\r");
      frame = await waitForFrameText(setup, "run tk-tui");
      expect(frame).toContain("is in another project");
    } finally { await done(); }
  });

  test("a live event from another project refreshes the rows", async () => {
    const alpha = await project("alpha", ["alpha task"]);
    const beta = await project("beta", ["beta task"]);
    const { setup, done } = await mount(alpha);
    try {
      await setup.mockInput.pressKey("5");
      await waitForFrameText(setup, "INBOX");
      await setup.mockInput.pressKey("a");
      await waitForFramePredicate(setup, (value) => value.includes("beta task") && value.includes("alpha task"));
      tk(beta, "create", "beta arrived live");
      const frame = await waitForFrameText(setup, "beta arrived live", 20000);
      expect(frame).toContain("project: all projects");
    } finally { await done(); }
  });

  test("without a daemon source the view says so", async () => {
    const root = scratchDir("tk-inbox-nosource-");
    const store = await openTuiStore(root);
    const setup = await testRender(<App store={store} actor="tester" onQuit={() => {}} />, { width: 110, height: 20, useThread: false });
    try {
      await setup.mockInput.pressKey("5");
      await waitForFrameText(setup, "inbox needs the tk daemon");
    } finally { setup.renderer.destroy(); await store.close(); }
  });
});
