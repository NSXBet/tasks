import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { taskStoreCommentStore } from "@tasks/review";
import { App } from "../src/app/App.js";
import { openTuiStore } from "../src/store.js";
import { captureCommand, captureTerminal, detectMultiplexer, saveCapture, spawnRunner, terminalSource } from "../src/annotate/terminal.js";
import { cleanupFixtures, repoWithIssue, scratchDir, slotsFor } from "./fixtures.js";
import { waitForFrameText } from "./wait.js";

afterEach(cleanupFixtures);

const ok = (stdout: string) => async () => ({ code: 0, stdout, stderr: "" });

describe("terminal capture", () => {
  test("picks the multiplexer by environment: cmux, herdr, tmux", () => {
    expect(detectMultiplexer({ CMUX_SURFACE_ID: "s", TMUX: "x" })).toBe("cmux");
    expect(detectMultiplexer({ HERDR_ENV: "1", TMUX: "x" })).toBe("herdr");
    expect(detectMultiplexer({ TMUX: "/tmp/tmux" })).toBe("tmux");
    expect(detectMultiplexer({})).toBeNull();
  });

  test("builds the read-only capture command per multiplexer", () => {
    const base = { lines: 120, surface: null };
    expect(captureCommand({ ...base, surface: "surface:2", env: { CMUX_WORKSPACE_ID: "w" } })).toMatchObject({ argv: ["cmux", "read-screen", "--surface", "surface:2", "--scrollback", "--lines", "120"] });
    expect(captureCommand({ ...base, env: { CMUX_SURFACE_ID: "S" } })).toMatchObject({ argv: ["cmux", "read-screen", "--scrollback", "--lines", "120"], ref: "S" });
    expect(captureCommand({ ...base, surface: "p1", env: { HERDR_ENV: "1" } })).toMatchObject({ argv: ["herdr", "pane", "read", "p1", "--source", "recent", "--lines", "120", "--format", "text"] });
    expect(captureCommand({ ...base, env: { HERDR_ENV: "1" } })).toHaveProperty("error");
    expect(captureCommand({ ...base, surface: "%3", env: { TMUX: "x" } })).toMatchObject({ argv: ["tmux", "capture-pane", "-p", "-t", "%3", "-S", "-120"] });
    expect(captureCommand({ ...base, env: { TMUX: "x" } })).toMatchObject({ argv: ["tmux", "capture-pane", "-p", "-S", "-120"] });
    expect(captureCommand({ ...base, env: {} })).toHaveProperty("error");
    expect(captureCommand({ ...base, env: { TMUX: "x" }, backend: "herdr", surface: "p" })).toMatchObject({ backend: "herdr" });
  });

  test("captures through a fake runner; failures and empty panes are errors", async () => {
    const seen: string[][] = [];
    const run = async (argv: readonly string[]) => { seen.push([...argv]); return { code: 0, stdout: "$ bun test\r\n3 pass\n\n\n", stderr: "" }; };
    const result = await captureTerminal({ surface: "surface:2", lines: 50, env: { CMUX_SURFACE_ID: "x" } }, run, new Date("2026-11-22T10:15:00.250Z"));
    expect(result.ok && result.capture).toMatchObject({ backend: "cmux", ref: "surface:2", text: "$ bun test\n3 pass", stamp: "20261122T101500Z", path: "tk:terminal:surface:2:20261122T101500Z" });
    expect(seen[0]![0]).toBe("cmux");
    expect(await captureTerminal({ surface: null, lines: 5, env: { TMUX: "x" } }, async () => ({ code: 1, stdout: "", stderr: "no server" }))).toMatchObject({ ok: false });
    expect(await captureTerminal({ surface: null, lines: 5, env: { TMUX: "x" } }, ok("  \n"))).toMatchObject({ ok: false });
  });

  test("spawnRunner runs a fake multiplexer binary from PATH (never a real terminal)", async () => {
    const bin = scratchDir("tk-fake-mux-");
    writeFileSync(join(bin, "tmux"), "#!/bin/sh\necho \"fake pane $*\"\n");
    chmodSync(join(bin, "tmux"), 0o755);
    const path = process.env["PATH"];
    process.env["PATH"] = `${bin}:${path}`;
    try {
      const result = await captureTerminal({ surface: "%1", lines: 7, env: { TMUX: "x" } }, spawnRunner);
      expect(result.ok && result.capture.text).toBe("fake pane capture-pane -p -t %1 -S -7");
    } finally {
      process.env["PATH"] = path;
    }
  });

  test("terminalSource fences the text so backticks inside cannot close it; saveCapture keeps the text", () => {
    expect(terminalSource("a\n```\nb")).toBe("````\na\n```\nb\n````");
    const dir = scratchDir("tk-cap-");
    const file = saveCapture(dir, { backend: "tmux", ref: "%3", text: "hello", stamp: "20261122T101500Z", path: "p", name: "n" });
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("hello\n");
  });
});

describe("terminal annotator", () => {
  test("renders the capture as one code block and stores a note on the task under the terminal path", async () => {
    const { repo, id } = repoWithIssue();
    const store = await openTuiStore(repo);
    const captured = await captureTerminal({ surface: "surface:2", lines: 20, env: { CMUX_SURFACE_ID: "x" } }, ok("$ bun test\nerror: boom happened\n3 pass"));
    if (!captured.ok) throw new Error(captured.error);
    const { capture } = captured;
    const setup = await testRender(
      <App store={store} actor="tester" onQuit={() => {}} boot={slotsFor({ view: "annotate", reviewId: id, targetId: id, annotate: { issueId: id, path: capture.path, terminal: { name: capture.name, text: capture.text } } })} />,
      { width: 90, height: 24, useThread: false },
    );
    try {
      await waitForFrameText(setup, "error: boom happened", 12000);
      expect(setup.captureCharFrame()).toContain("terminal surface:2");
      await Bun.sleep(150);
      for (const key of ["j", "c"]) { await setup.mockInput.pressKey(key); await Bun.sleep(60); }
      await waitForFrameText(setup, "enter save", 6000);
      await Bun.sleep(150);
      await setup.mockInput.typeText("why?");
      setup.mockInput.pressEnter();
      const deadline = performance.now() + 8000;
      for (;;) {
        const threads = (await taskStoreCommentStore(store.surface.store).listThreads(id)).threads;
        if (threads.length > 0) {
          expect(threads[0]!.filePath).toBe(capture.path);
          expect(threads[0]!.anchor?.quote).toContain("bun test");
          break;
        }
        if (performance.now() > deadline) throw new Error("no thread");
        await Bun.sleep(75);
      }
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 40000);
});
