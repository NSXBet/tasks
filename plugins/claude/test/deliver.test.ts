import { describe, expect, it } from 'bun:test';
import { annotationFeedback as pluginFeedback, approvalMessage as pluginApproval, diffFeedback as pluginDiffFeedback, formatPrompt, GATE_APPROVED as pluginApproved, parseDeliveries, ReviewWake, type Delivery, type Host, type RunResult } from '../hooks/deliver';
import { annotationFeedback as sharedFeedback, diffFeedback as sharedDiffFeedback, type DiffFeedbackEntry, type FeedbackEntry } from '../../../packages/review/src/core/annotate/feedback';
import { approvalMessage as sharedApproval, GATE_APPROVED as sharedApproved } from '../../../packages/review/src/core/annotate/gate';

const P1 = { key: 'tasks-1a2b3c', path: '/w/tasks' };
const P2 = { key: 'other-9f8e7d', path: '/w/other' };

const comment = (seq: number, task = 'tasks-x1', project = P1, body = `fix ${seq}`): Delivery => ({
  project, seq, task, kind: 'comment', at: '2026-11-21T00:00:00Z', actor: 'yuri',
  comment: { id: `c${seq}`, file: 'src/a.ts', line: seq, location: null, body },
});
const verdict = (seq: number, kind: 'approved' | 'rejected', task = 'tasks-x1', project = P1): Delivery => ({ project, seq, task, kind, at: '2026-11-21T00:00:00Z', actor: 'yuri' });

const note = (seq: number, body: string, task = 'tasks-x1', project = P1): Delivery => ({
  project, seq, task, kind: 'note', at: '2026-11-21T00:00:00Z', actor: 'yuri',
  comment: { id: `n${seq}`, file: null, line: null, location: null, body },
});

const answer = (seq: number, task = 'tasks-x1', project = P1): Delivery => ({
  project, seq, task, kind: 'answer', at: '2026-11-21T00:00:00Z', actor: 'yuri',
  answer: {
    thread: 'm-1', comment: 'tkr-m-1:1',
    message: 'Two decisions before I wire the retry worker.\n\n:::question\nWhich queue?\n- [ ] jobs\n- [ ] retries\n:::',
    questions: [
      { key: 'q1', kind: 'single', prompt: 'Which queue?', choices: ['jobs', 'retries'], recommended: 'retries', answer: ['retries'] },
      { key: 'q2', kind: 'multi', prompt: 'Which alerts?', choices: ['Slack', 'Email', 'Pager'], recommended: 'Slack and Email', answer: ['Slack', 'Pager'] },
      { key: 'q3', kind: 'single', prompt: 'Which region?', choices: ['eu', 'us'], answer: 'both, eu first' },
      { key: 'q4', kind: 'text', prompt: 'Name for the queue?', answer: 'retry-hooks\nor hooks-retry' },
      { key: 'q5', kind: 'text', prompt: 'Anything else?', answer: null },
    ],
    note: 'go ahead',
  },
});

/**
 * A fake engine + tk daemon: `tk deliveries` answers from `pending` minus what
 * was acked; `ack` moves the per-project cursor; mkdir/rmdir share `dirs`
 * (so two wakes on one fake model two processes on one machine).
 */
class World {
  pending: Delivery[] = [];
  cursors = new Map<string, number>();
  dirs = new Set<string>();
  submitted: string[] = [];
  drop: string | null = null;
  ackFails = false;
  calls: string[][] = [];

  host(): Host & { logs: string[] } {
    const logs: string[] = [];
    return {
      logs,
      run: async (argv): Promise<RunResult> => {
        this.calls.push([...argv]);
        const ok = (stdout = ''): RunResult => ({ exitCode: 0, stdout, stderr: '' });
        if (argv[0] === 'mkdir') {
          if (argv[1] === '-p') return ok();
          if (this.dirs.has(argv[1]!)) return { exitCode: 1, stdout: '', stderr: 'exists' };
          this.dirs.add(argv[1]!);
          return ok();
        }
        if (argv[0] === 'rmdir') { this.dirs.delete(argv[1]!); return ok(); }
        if (argv[0] === 'tk' && argv[1] === 'deliveries' && argv[2] === 'ack') {
          if (this.ackFails) return { exitCode: 1, stdout: '', stderr: 'daemon down' };
          const root = argv[argv.indexOf('--root') + 1]!;
          const seq = Number(argv[argv.indexOf('--seq') + 1]);
          this.cursors.set(root, Math.max(seq, this.cursors.get(root) ?? 0));
          return ok('{}');
        }
        if (argv[0] === 'tk' && argv[1] === 'deliveries') {
          const items = this.pending.filter((item) => item.seq > (this.cursors.get(item.project.path) ?? 0));
          return ok(JSON.stringify({ session: 's1', items, skipped: [] }));
        }
        return { exitCode: 127, stdout: '', stderr: 'unknown' };
      },
      submit: async (text) => {
        if (this.drop !== null) return this.drop;
        this.submitted.push(text);
        return null;
      },
      log: (text) => { logs.push(text); },
    };
  }

  wake(host = this.host()): ReviewWake {
    return new ReviewWake(host, { session: 's1', cwd: '/w/tasks', tk: ['tk'], claimsDir: '/state/claims', waitSec: 0 });
  }
}

describe('formatPrompt', () => {
  it('a rejection with comments: one section per task, numbered comments, the fix-and-finish steps with the session id', () => {
    const text = formatPrompt([comment(3), comment(4, 'tasks-x1', P1, 'second'), verdict(5, 'rejected')], 's1', '/w/tasks');
    expect(text).toContain('Review on tasks-x1 (project tasks-1a2b3c): rejected by yuri.');
    expect(text).toContain('2 review comments sent to you:');
    expect(text).toContain('1) src/a.ts:3 — fix 3');
    expect(text).toContain('2) src/a.ts:4 — second');
    expect(text).toContain('`tk finish tasks-x1 --session s1`');
    expect(text).toContain('`tk comments tasks-x1`');
  });

  it('a plain note to the agent is its own section, with no review or finish steps', () => {
    const text = formatPrompt([note(7, 'also bump the docs')], 's1', '/w/tasks');
    expect(text).toContain('Note on tasks-x1 (project tasks-1a2b3c).');
    expect(text).toContain('A note addressed to you:');
    expect(text).toContain('- yuri: also bump the docs');
    expect(text).not.toContain('Review on');
    expect(text).not.toContain('tk comments');
  });

  it('notes next to a verdict ride the review section', () => {
    const text = formatPrompt([note(7, 'one thing'), verdict(8, 'approved')], 's1', '/w/tasks');
    expect(text).toContain('Review on tasks-x1 (project tasks-1a2b3c): approved by yuri.');
    expect(text).toContain('A note addressed to you:');
  });

  it('an approval says the reviewer lands it; another project gets -C', () => {
    const text = formatPrompt([verdict(9, 'approved', 'other-7', P2)], 's1', '/w/tasks');
    expect(text).toContain('Review on other-7 (project other-9f8e7d): approved by yuri.');
    expect(text).toContain("the reviewer's `tk close` lands it — do not merge by hand");
    const rejected = formatPrompt([verdict(9, 'rejected', 'other-7', P2)], 's1', '/w/tasks');
    expect(rejected).toContain('`tk -C /w/other finish other-7 --session s1`');
  });

  it('comments alone (sent without a verdict) still ask for the fix', () => {
    const text = formatPrompt([comment(1)], 's1', '/w/tasks');
    expect(text).toContain('Review on tasks-x1 (project tasks-1a2b3c).');
    expect(text).toContain('1 review comment sent to you:');
  });

  it('an answer reads like Plannotator: note, "Answers to your questions", your recommendation, Other, quoted text, Unanswered', () => {
    const text = formatPrompt([answer(11)], 's1', '/w/tasks');
    expect(text.startsWith('[tk answers — delivered to this session by the tk Claude Code plugin]')).toBe(true);
    expect(text).toContain('Answer on tasks-x1 (project tasks-1a2b3c) from yuri, to your message m-1.');
    expect(text).toContain('Your message: Two decisions before I wire the retry worker.');
    expect(text).not.toContain(':::question');
    expect(text).toContain('yuri wrote: go ahead');
    expect(text).toContain('Answers to your questions:');
    expect(text).toContain('### Q1. Which queue?\nAnswer: retries (your recommendation)');
    expect(text).toContain('### Q2. Which alerts?\nAnswer:\n- Slack\n- Pager');
    expect(text).toContain('### Q3. Which region?\nAnswer: Other: both, eu first');
    expect(text).toContain('### Q4. Name for the queue?\nAnswer:\n> retry-hooks\n> or hooks-retry');
    expect(text).toContain('Unanswered:\n- Q5. Anything else?');
    expect(text).toContain('`tk ask tasks-x1 --session s1`');
    expect(text).not.toContain('Review on');
  });

  it('answers ride beside review items in one prompt; another project gets -C', () => {
    const text = formatPrompt([answer(2, 'other-7', P2), verdict(3, 'approved')], 's1', '/w/tasks');
    expect(text.startsWith('[tk review — delivered')).toBe(true);
    expect(text).toContain('Answer on other-7 (project other-9f8e7d)');
    expect(text).toContain('`tk -C /w/other ask other-7 --session s1`');
    expect(text).toContain('Review on tasks-x1 (project tasks-1a2b3c): approved by yuri.');
  });

  it('notes on a quote (tk annotator) read as Plannotator numbered feedback per document; line comments stay a list', () => {
    const annotated = (seq: number, file: string, line: number, kind: 'comment' | 'looks_good' | 'delete', quote: string, body: string, endLine: number | null = null): Delivery => ({
      project: P1, seq, task: 'tasks-x1', kind: 'comment', at: '2026-11-21T00:00:00Z', actor: 'yuri',
      comment: { id: `a${seq}`, file, line, location: `${file}:${line}`, body, annotation: { kind, quote, endLine } },
    });
    const text = formatPrompt([
      comment(1),
      annotated(2, 'tk:description', 12, 'comment', 'login page', 'Which page?\nBe specific.'),
      annotated(3, 'tk:description', 14, 'delete', 'Drop the `legacy` path.', "I don't want this."),
      annotated(4, 'docs/plan.md', 3, 'looks_good', 'the plan', 'Looks good.', 5),
    ], 's1', '/w/tasks');
    expect(text).toContain('4 review comments sent to you:\n1) src/a.ts:1 — fix 1\n');
    expect(text).toContain(
      '# Annotations on the description of tasks-x1\n\n'
      + '## Annotation 1 (line 12)\nComment on: "login page"\n> Which page?\n> Be specific.\n\n'
      + '## Annotation 2 (line 14)\nRemove this:\n```\nDrop the `legacy` path.\n```\n> I don\'t want this.\n',
    );
    expect(text).toContain('# Annotations on docs/plan.md\n\n## Annotation 1 (lines 3–5)\nLooks good: "the plan"\n');
    expect(text).not.toContain('> Looks good.');
    expect(text).toContain('tk comments tasks-x1');
  });

  it('notes on the agent\'s last reply say so, quote as Plannotator does, and ask for an answer rather than a finish', () => {
    const reply = (seq: number, quote: string, body: string): Delivery => ({
      project: P1, seq, task: 'tasks-x1', kind: 'comment', at: '2026-11-21T00:00:00Z', actor: 'yuri',
      comment: { id: `r${seq}`, file: 'tk:reply:s1:u-9', line: 3, location: 'tk:reply:s1:u-9:3', body, annotation: { kind: 'comment', quote, endLine: null } },
    });
    const text = formatPrompt([reply(1, 'we can skip the migration', 'Why skip it?')], 's1', '/w/tasks');
    expect(text).toContain('These notes are about your last reply');
    expect(text).toContain('# Annotations on your last reply\n\n## Annotation 1 (line 3)\nComment on: "we can skip the migration"\n> Why skip it?');
    expect(text).toContain('Answer or act on these notes in your next turn');
    expect(text).not.toContain('finish tasks-x1');
  });

  it('the plugin feedback renderer is the shared one, byte for byte', () => {
    const entries: FeedbackEntry[] = [
      { kind: 'comment', quote: 'a  b\nc', body: 'x\ny', lines: { line: 1, endLine: 2 } },
      { kind: 'delete', quote: 'has ``` fence', body: '', lines: null },
      { kind: 'looks_good', quote: 'q', body: 'nice', lines: { line: 4, endLine: 4 } },
    ];
    expect(pluginFeedback('doc.md', entries)).toBe(sharedFeedback('doc.md', entries));
  });

  it('notes on diff lines, files and the whole change read as Plannotator\'s code-review feedback', () => {
    const diff = (seq: number, file: string | null, line: number | null, annotation: NonNullable<Delivery['comment']>['annotation'], body: string): Delivery => ({
      project: P1, seq, task: 'tasks-x1', kind: 'comment', at: '2026-11-21T00:00:00Z', actor: 'yuri',
      comment: { id: `d${seq}`, file, line, location: null, body, annotation },
    });
    const text = formatPrompt([
      comment(1),
      diff(2, 'src/a.ts', 12, { kind: 'comment', quote: 'const t = req.headers.authorization;\nnext();', endLine: 13, side: 'new' }, 'Missing auth check here.'),
      diff(3, 'src/a.ts', 7, { kind: 'delete', quote: 'legacy()', endLine: 7, side: 'old' }, ''),
      diff(4, 'src/a.ts', null, { kind: 'comment', quote: '', endLine: null, side: 'new', scope: 'file' }, 'Split this file.'),
      diff(5, 'tk:change', null, { kind: 'comment', quote: '', endLine: null, side: 'new', scope: 'change' }, 'Two PRs, please.'),
    ], 's1', '/w/tasks');
    expect(text).toContain('5 review comments sent to you:\n1) src/a.ts:1 — fix 1\n');
    expect(text).toContain(
      '# Code Review Feedback\n\n**Diff:** the changes of tasks-x1\n\n## Global comments\n\nTwo PRs, please.\n\n## src/a.ts\n\n### File Comment\nSplit this file.\n\n'
      + "### Line 7 (old)\nI don't want this.\n\n**Remove this:**\n```\nlegacy()\n```\n\n"
      + '### Lines 12-13 (new)\nMissing auth check here.\n\n**Highlighted text:**\n```\nconst t = req.headers.authorization;\nnext();\n```',
    );
    expect(text).not.toContain('# Annotations on');
  });

  it('the plugin diff feedback renderer is the shared one, byte for byte', () => {
    const entries: DiffFeedbackEntry[] = [
      { kind: 'comment', scope: 'line', path: 'b.ts', side: 'new', line: 2, endLine: 5, quote: 'a ``` b', body: 'x\ny' },
      { kind: 'delete', scope: 'line', path: 'a.ts', side: 'old', line: 9, endLine: 9, quote: '', body: '' },
      { kind: 'looks_good', scope: 'file', path: 'a.ts', side: 'new', line: null, endLine: null, quote: '', body: 'fine' },
      { kind: 'comment', scope: 'change', path: 'tk:change', side: 'new', line: null, endLine: null, quote: '', body: 'all' },
      { kind: 'comment', scope: 'line', path: 'c\n.ts', side: 'new', line: 1, endLine: 1, quote: Array.from({ length: 45 }, (_, i) => `l${i}`).join('\n'), body: 'long' },
    ];
    expect(pluginDiffFeedback('the changes of t', entries)).toBe(sharedDiffFeedback('the changes of t', entries));
    expect(pluginDiffFeedback('x', [])).toBe(sharedDiffFeedback('x', []));
  });

  it('the gate texts are the shared ones, byte for byte', () => {
    expect(pluginApproved).toBe(sharedApproved);
    for (const [feedback, context] of [['', 'File: a.md'], ['# Annotations on a.md\n\n## Annotation 1\nx\n\n', 'File: a.md'], ['notes', '']] as const) {
      expect(pluginApproval(feedback, context)).toBe(sharedApproval(feedback, context));
    }
  });

  describe('a gated review (tk annotate --gate): Plannotator\'s decision texts', () => {
    const gate = (seq: number, decision: 'approved' | 'annotated', task = 'tasks-x1'): Delivery => ({ project: P1, seq, task, kind: 'gate', at: '2026-11-21T00:00:00Z', actor: 'yuri', gate: { decision } });
    const quoted = (seq: number, file = 'docs/plan.md'): Delivery => ({
      project: P1, seq, task: 'tasks-x1', kind: 'comment', at: '2026-11-21T00:00:00Z', actor: 'yuri',
      comment: { id: `a${seq}`, file, line: 3, location: `${file}:3`, body: 'Which page?', annotation: { kind: 'comment', quote: 'login page', endLine: null } },
    });
    const head = '[tk review — delivered to this session by the tk Claude Code plugin]\n\n';

    it('approved with nothing else: "The user approved." and nothing more', () => {
      expect(formatPrompt([verdict(1, 'approved'), gate(2, 'approved')], 's1', '/w/tasks')).toBe(`${head}The user approved.`);
    });

    it('approved with notes: "# Approved with Notes", the file, the numbered feedback', () => {
      const text = formatPrompt([quoted(1), verdict(2, 'approved'), gate(3, 'approved')], 's1', '/w/tasks');
      expect(text).toBe(`${head}${sharedApproval('# Annotations on docs/plan.md\n\n## Annotation 1 (line 3)\nComment on: "login page"\n> Which page?', 'File: docs/plan.md')}`);
      expect(text).toContain('# Approved with Notes\n\nThe artifact is approved. The notes below are non-blocking guidance');
      expect(text).not.toContain('approved by');
    });

    it('annotated: the numbered feedback only', () => {
      const text = formatPrompt([quoted(1), gate(2, 'annotated')], 's1', '/w/tasks');
      expect(text).toBe(`${head}# Annotations on docs/plan.md\n\n## Annotation 1 (line 3)\nComment on: "login page"\n> Which page?`);
    });

    it('a note on the description names the task', () => {
      const text = formatPrompt([quoted(1, 'tk:description'), gate(2, 'approved')], 's1', '/w/tasks');
      expect(text).toContain('Task: tasks-x1 (description)\n\n# Annotations on the description of tasks-x1');
    });
  });

  it('parseDeliveries keeps well-formed items and refuses other output', () => {
    expect(parseDeliveries('nope')).toBeNull();
    expect(parseDeliveries(JSON.stringify({ items: [comment(1), { seq: 'x' }] }))).toHaveLength(1);
  });
});

describe('ReviewWake', () => {
  it('delivers one prompt per batch across projects, acks each project, never twice', async () => {
    const world = new World();
    world.pending = [comment(3), verdict(4, 'rejected'), verdict(7, 'approved', 'other-7', P2)];
    const wake = world.wake();
    await wake.tick();
    expect(world.submitted).toHaveLength(1);
    expect(world.submitted[0]).toContain('tasks-x1');
    expect(world.submitted[0]).toContain('other-7');
    expect(world.cursors.get(P1.path)).toBe(4);
    expect(world.cursors.get(P2.path)).toBe(7);
    await wake.tick();
    await wake.tick();
    expect(world.submitted).toHaveLength(1);
    // A new event: a second, separate batch.
    world.pending.push(verdict(8, 'approved'));
    await wake.tick();
    expect(world.submitted).toHaveLength(2);
    expect(world.submitted[1]).toContain('approved');
    expect(world.submitted[1]).not.toContain('1) src/a.ts:3');
  });

  it('holds what it finds while a turn runs and delivers when the turn completes', async () => {
    const world = new World();
    const wake = world.wake();
    wake.onTurnStart();
    world.pending = [verdict(2, 'rejected')];
    await wake.tick();
    expect(world.submitted).toEqual([]);
    await wake.onTurnComplete();
    expect(world.submitted).toHaveLength(1);
  });

  it('two processes on one session: the mkdir claim lets exactly one submit', async () => {
    const world = new World();
    world.pending = [verdict(2, 'rejected')];
    world.ackFails = true; // the first process has not acked yet when the second looks
    const a = world.wake();
    const b = world.wake();
    await Promise.all([a.tick(), b.tick()]);
    expect(world.submitted).toHaveLength(1);
    world.ackFails = false;
    await a.tick();
    await b.tick();
    expect(world.submitted).toHaveLength(1);
    expect(world.cursors.get(P1.path)).toBe(2);
  });

  it('claim folders are removed once the ack lands, and kept while the ack is owed', async () => {
    const world = new World();
    world.pending = [verdict(2, 'rejected')];
    world.ackFails = true;
    const wake = world.wake();
    await wake.tick();
    expect(world.submitted).toHaveLength(1);
    expect(world.dirs.size).toBe(1);
    world.ackFails = false;
    await wake.tick();
    expect(world.dirs.size).toBe(0);
    expect(world.submitted).toHaveLength(1);
  });

  it('a note is delivered like any other item', async () => {
    const world = new World();
    world.pending = [note(3, 'ping')];
    await world.wake().tick();
    expect(world.submitted).toHaveLength(1);
    expect(world.submitted[0]).toContain('ping');
    expect(world.dirs.size).toBe(0);
  });

  it('an answer is delivered once, then acked', async () => {
    const world = new World();
    world.pending = [answer(4)];
    const wake = world.wake();
    await wake.tick();
    await wake.tick();
    expect(world.submitted).toHaveLength(1);
    expect(world.submitted[0]).toContain('Answers to your questions:');
    expect(world.cursors.get(P1.path)).toBe(4);
  });

  it('a dropped prompt gives the claim back and waits for the next turn, then delivers once', async () => {
    const world = new World();
    world.pending = [verdict(2, 'rejected')];
    world.drop = 'the session was stopped';
    const host = world.host();
    const wake = world.wake(host);
    await wake.tick();
    expect(world.submitted).toEqual([]);
    expect(world.dirs.size).toBe(0);
    expect(host.logs.join('\n')).toContain('will retry');
    world.drop = null;
    await wake.tick(); // paused until the person's next turn
    expect(world.submitted).toEqual([]);
    wake.onTurnStart();
    await wake.onTurnComplete();
    expect(world.submitted).toHaveLength(1);
    expect(world.cursors.get(P1.path)).toBe(2);
  });

  it('a failed ack is retried on later ticks without resubmitting', async () => {
    const world = new World();
    world.pending = [verdict(2, 'approved')];
    world.ackFails = true;
    const wake = world.wake();
    await wake.tick();
    await wake.tick();
    expect(world.submitted).toHaveLength(1);
    world.ackFails = false;
    await wake.tick();
    expect(world.cursors.get(P1.path)).toBe(2);
    await wake.tick();
    expect(world.submitted).toHaveLength(1);
  });

  it('tk failing is logged, nothing submitted', async () => {
    const world = new World();
    const host = world.host();
    const broken: Host = { ...host, run: async () => ({ exitCode: 1, stdout: '', stderr: 'tk: command not found' }) };
    const wake = world.wake({ ...broken, logs: host.logs } as never);
    await wake.tick();
    expect(world.submitted).toEqual([]);
    expect(host.logs.join('\n')).toContain('command not found');
  });
});
