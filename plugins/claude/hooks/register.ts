/**
 * tk's Claude Code hooks module: the review wake (deliver.ts). Every `$` call
 * lives here; the logic is plain code over a Host so bun tests drive it.
 *
 * - session.start: learns the session id and folder, starts the tick.
 * - turn.start / turn.complete (main loop only): busy / idle; idle delivers.
 * - session.end: stops.
 *
 * Environment (read once at session start):
 *   TK_CLAUDE_WAKE=0   turn the wake off
 *   TK_CLAUDE_TK       command that runs tk (default `tk`), split on spaces,
 *                      e.g. `bun /path/to/tasks/packages/cli/src/tk.ts`
 *   TK_STATE_DIR / XDG_STATE_HOME / HOME   where delivery claims live
 *                      (`<state>/tk/claude-plugin/claims`, beside the registry)
 */
import type { Register } from 'claude-code';
import { ReviewWake, type Host } from './deliver';

const TICK_MS = 3_000;
const WAIT_SEC = 20;

let wake: ReviewWake | null = null;
let timer: { cancel: () => void } | null = null;

const stop = (): void => {
  timer?.cancel();
  timer = null;
  wake?.dispose();
  wake = null;
};

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const result = await next(e);
    try {
      if ((await $.env.get('TK_CLAUDE_WAKE')) === '0') return result;
      const session = String(await $.session.id());
      if (!session) return result;
      const stateEnv = await $.env.get('TK_STATE_DIR');
      const xdg = await $.env.get('XDG_STATE_HOME');
      const home = (await $.env.get('HOME')) ?? '';
      const stateDir = stateEnv || `${xdg || `${home}/.local/state`}/tk`;
      const tk = ((await $.env.get('TK_CLAUDE_TK')) || 'tk').split(' ').filter((part) => part !== '');
      const host: Host = {
        run: async (argv, init) => {
          const out = await $.process.run(argv, init?.timeoutMs !== undefined ? { timeoutMs: init.timeoutMs } : undefined);
          return { exitCode: out.exitCode, stdout: out.stdout, stderr: out.stderr };
        },
        submit: async (text) => {
          const answer = (await $.prompt.submit({ text })) as { drop?: unknown } | null | undefined;
          if (answer && typeof answer === 'object' && answer.drop !== undefined && answer.drop !== null && answer.drop !== false) {
            return typeof answer.drop === 'string' && answer.drop !== '' ? answer.drop : 'dropped';
          }
          return null;
        },
        log: (text) => { void Promise.resolve($.ui.log(text, { to: 'debug' })).catch(() => undefined); },
      };
      stop();
      wake = new ReviewWake(host, { session, cwd: e.cwd, tk, claimsDir: `${stateDir}/claude-plugin/claims`, waitSec: WAIT_SEC });
      const current = wake;
      timer = $.clock.every(TICK_MS, () => { void current.tick(); });
    } catch {
      // The wake is a convenience: never fail the session over it.
    }
    return result;
  });

  on('turn.start', async (_$, e, next) => {
    if (!e.agentId) wake?.onTurnStart();
    return next(e);
  });

  on('turn.complete', async (_$, e, next) => {
    const result = await next(e);
    if (!e.agentId && wake) void wake.onTurnComplete();
    return result;
  });

  on('session.end', async (_$, e, next) => {
    stop();
    return next(e);
  });
};
