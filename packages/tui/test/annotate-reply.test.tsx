import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { pendingAgentDeliveries } from "@tasks/surface";
import { App } from "../src/app/App.js";
import { openTuiStore } from "../src/store.js";
import { claudeCodeHost, claudeProjectSlug, lastReplyOf, validSessionId } from "../src/annotate/transcript.js";
import { lastReplyLaunch, taskFinishedBy } from "../src/annotate/launch.js";
import { resolveTarget, bootSink } from "../src/app/routes.js";
import { cleanupFixtures, repoWithWork, scratchDir, slotsFor, tk } from "./fixtures.js";
import { waitForFramePredicate, waitForFrameText } from "./wait.js";
import { formatPrompt, type Delivery } from "../../../plugins/claude/hooks/deliver.js";

// Fixture transcripts only: the user's real ~/.claude is never read (CLAUDE_CONFIG_DIR points at a scratch dir).
const line = (value: unknown): string => `${JSON.stringify(value)}\n`;
const FIXTURE = [
  line({ type: "user", uuid: "u1", message: { role: "user", content: "do the thing" } }),
  line({ type: "assistant", uuid: "a1", message: { id: "m1", role: "assistant", content: [{ type: "text", text: "Old reply." }] } }),
  line({ type: "user", uuid: "u2", message: { role: "user", content: [{ type: "tool_result", content: "x" }] } }),
  line({ type: "progress", uuid: "p1" }),
  "not json at all\n",
  line({ type: "assistant", uuid: "a2", message: { id: "m2", role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "# Plan\n\nWe can skip the migration, it is small." }] } }),
  line({ type: "assistant", uuid: "a3", message: { id: "m2", role: "assistant", content: [{ type: "tool_use", name: "Bash", input: {} }] } }),
  line({ type: "assistant", uuid: "a4", message: { id: "m2", role: "assistant", content: [{ type: "text", text: "Then ship it." }] } }),
  line({ type: "assistant", uuid: "side", isSidechain: true, message: { id: "m3", role: "assistant", content: [{ type: "text", text: "sub-agent chatter" }] } }),
].join("");

describe("last reply reader (Claude Code)", () => {
  test("the newest assistant text, chunks of one message joined, sidechains / tool lines / bad lines skipped", () => {
    const reply = lastReplyOf(FIXTURE, "s1");
    expect(reply).toEqual({ host: "claude-code", session: "s1", uuid: "a2", text: "# Plan\n\nWe can skip the migration, it is small.\n\nThen ship it.", at: null });
    expect(lastReplyOf(line({ type: "user", uuid: "u", message: { role: "user", content: "hi" } }), "s1")).toBeNull();
    expect(lastReplyOf("", "s1")).toBeNull();
  });

  test("session ids and the project slug", () => {
    expect(validSessionId("8c12d519-7616-4433-a6d2-49c031d667e6")).toBe(true);
    expect(validSessionId("../x")).toBe(false);
    expect(validSessionId("a:b")).toBe(false);
    expect(claudeProjectSlug("/Users/me/.work/repo")).toBe("-Users-me--work-repo");
  });

  test("finds a session's transcript in the project (or any project) and lists the newest sessions that hold a reply", async () => {
    const config = scratchDir("tk-claude-");
    const projects = join(config, "projects");
    const here = join(projects, claudeProjectSlug("/w/proj"));
    const other = join(projects, "-elsewhere");
    mkdirSync(here, { recursive: true });
    mkdirSync(other, { recursive: true });
    writeFileSync(join(here, "old.jsonl"), line({ type: "assistant", uuid: "o1", message: { id: "x", role: "assistant", content: [{ type: "text", text: "older reply" }] } }));
    writeFileSync(join(here, "new.jsonl"), FIXTURE);
    writeFileSync(join(here, "empty.jsonl"), line({ type: "user", uuid: "u", message: { role: "user", content: "hi" } }));
    writeFileSync(join(other, "away.jsonl"), line({ type: "assistant", uuid: "w1", message: { id: "y", role: "assistant", content: [{ type: "text", text: "from elsewhere" }] } }));
    utimesSync(join(here, "old.jsonl"), 1000, 1000);
    utimesSync(join(here, "new.jsonl"), 2000, 2000);
    utimesSync(join(here, "empty.jsonl"), 3000, 3000);
    const host = claudeCodeHost(config);
    const recent = await host.recent(["/w/proj"], 25);
    expect(recent.map((choice) => choice.session)).toEqual(["new", "old"]);
    expect(recent[0]!.preview).toStartWith("# Plan We can skip");
    expect((await host.recent(["/w/proj"], 1)).map((choice) => choice.session)).toEqual(["new"]);
    expect((await host.lastReply("new", ["/w/proj"]))?.uuid).toBe("a2");
    expect((await host.lastReply("away", ["/w/proj"]))?.text).toBe("from elsewhere");
    expect(await host.lastReply("missing", ["/w/proj"])).toBeNull();
    expect(await host.lastReply("../../etc/passwd", ["/w/proj"])).toBeNull();
  });
});

describe("annotate --last launch", () => {
  const issues = [
    { id: "t-1", metadata: { agent_session: "s1", finished_at: "2026-11-20T00:00:00Z" } },
    { id: "t-2", metadata: { agent_session: "s1", finished_at: "2026-11-21T00:00:00Z" } },
    { id: "t-3", metadata: {} },
  ];

  test("the task a session most recently finished; --task wins; no session = the picker", () => {
    expect(taskFinishedBy(issues, "s1")).toBe("t-2");
    expect(taskFinishedBy(issues, "nobody")).toBeNull();
    expect(lastReplyLaunch({ session: "s1", task: null, issues })).toEqual({ ok: true, link: "tk://annotate/t-2?last=s1" });
    expect(lastReplyLaunch({ session: "s1", task: "t-3", issues })).toEqual({ ok: true, link: "tk://annotate/t-3?last=s1" });
    expect(lastReplyLaunch({ session: null, task: null, issues })).toEqual({ ok: true, link: "tk://annotate/_?last=-" });
    expect(lastReplyLaunch({ session: "nobody", task: null, issues }).ok).toBe(false);
    expect(lastReplyLaunch({ session: "s1", task: "nope", issues }).ok).toBe(false);
    expect(lastReplyLaunch({ session: "../x", task: "t-1", issues }).ok).toBe(false);
  });

  test("the links resolve to a reply target", () => {
    const boot = (link: string) => {
      const resolved = resolveTarget(link);
      if (!resolved.ok) throw new Error(resolved.error);
      const { sink, slots } = bootSink();
      resolved.target.apply(sink);
      return slots;
    };
    expect(boot("tk://annotate/t-2?last=s1").annotate).toEqual({ issueId: "t-2", path: null, reply: { session: "s1" } });
    const pick = boot("tk://annotate/_?last=-");
    expect(pick.annotate).toEqual({ issueId: "", path: null, reply: { session: null } });
    expect(pick.reviewId).toBeNull();
    expect(pick.targetId).toBeNull();
  });
});

describe("annotating the agent's last reply", () => {
  let config = "";
  const saved = process.env["CLAUDE_CONFIG_DIR"];
  beforeEach(() => { config = scratchDir("tk-claude-"); process.env["CLAUDE_CONFIG_DIR"] = config; });
  afterEach(() => {
    if (saved === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = saved;
    cleanupFixtures();
  });

  test("notes on a reply are sent to the session the reply came from, not the task's finisher", async () => {
    const { repo, id, worktree } = repoWithWork();
    tk(repo, "finish", id, "--session", "finisher");
    const dir = join(config, "projects", claudeProjectSlug(worktree));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "replier.jsonl"), FIXTURE);
    const store = await openTuiStore(repo);
    const setup = await testRender(
      <App store={store} actor="tester" onQuit={() => {}} boot={slotsFor({ view: "annotate", reviewId: id, targetId: id, annotate: { issueId: id, path: null, reply: { session: "replier" } } })} />,
      { width: 100, height: 30, useThread: false },
    );
    try {
      await waitForFrameText(setup, "We can skip the migration", 12000);
      expect(setup.captureCharFrame()).toContain("the agent's last reply (replier)");
      for (const key of "jiwwwwwwwwwwwwwwwwwe") { await setup.mockInput.pressKey(key); await Bun.sleep(30); }
      await setup.mockInput.pressKey("c");
      await waitForFrameText(setup, "enter save", 6000);
      await Bun.sleep(150);
      await setup.mockInput.typeText("Why skip it?");
      setup.mockInput.pressEnter();
      await waitForFrameText(setup, "1 new", 8000);
      await setup.mockInput.pressKey("E");
      await waitForFramePredicate(setup, (frame) => frame.includes("✓ sent"), 8000);
      const tasksDir = store.surface.store.tasksDir;
      expect((await pendingAgentDeliveries(tasksDir, "finisher")).items).toEqual([]);
      const pending = await pendingAgentDeliveries(tasksDir, "replier");
      expect(pending.items).toHaveLength(1);
      expect(pending.items[0]!.comment?.file).toBe("tk:reply:replier:a2");
      const prompt = formatPrompt(pending.items.map((item) => ({ ...item, project: { key: "p", path: repo } })) as unknown as Delivery[], "replier", repo);
      expect(prompt).toContain("These notes are about your last reply");
      expect(prompt).toContain("# Annotations on your last reply\n\n## Annotation 1");
      expect(prompt).toContain("> Why skip it?");
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 60000);

  test("without a session the picker lists the project's newest sessions", async () => {
    const { repo, id, worktree } = repoWithWork();
    tk(repo, "finish", id, "--session", "replier");
    const dir = join(config, "projects", claudeProjectSlug(worktree));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "replier.jsonl"), FIXTURE);
    const store = await openTuiStore(repo);
    const setup = await testRender(
      <App store={store} actor="tester" onQuit={() => {}} boot={slotsFor({ view: "annotate", annotate: { issueId: "", path: null, reply: { session: null } } })} />,
      { width: 100, height: 30, useThread: false },
    );
    try {
      await waitForFrameText(setup, "j/k choose", 12000);
      const frame = setup.captureCharFrame();
      expect(frame).toContain(`replier  `);
      expect(frame).toContain(id);
      expect(frame).toContain("# Plan We can skip");
      expect(frame).not.toContain("ship it.");
      setup.mockInput.pressEnter();
      await waitForFrameText(setup, "last reply (replier)", 8000);
    } finally {
      setup.renderer.destroy();
      await store.close();
    }
  }, 60000);
});
