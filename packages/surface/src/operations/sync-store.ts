/** Store-level `syncReport` (read-only): the `Result` wrapper the Surface and the `issue.syncReport` verb use. */
import { err, ok, type Result } from '@tasks/application';
import type { SurfaceError } from '../errors.js';
import type { SurfaceStore } from '../store.js';
import { showIssue } from './query.js';
import { syncReport, type SyncReport } from './sync.js';

export const syncReportOf = async (store: SurfaceStore, id: string): Promise<Result<SyncReport, SurfaceError>> => {
  const shown = await showIssue(store, id);
  if (!shown.ok) return shown;
  try {
    return ok(await syncReport({ root: store.root, tasksDir: store.tasksDir }, shown.value));
  } catch (cause) {
    return err({ kind: 'runtime', message: cause instanceof Error ? cause.message : String(cause) });
  }
};
