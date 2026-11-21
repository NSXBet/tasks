// Keep every test (including spawned `tk` children, which inherit process.env)
// away from the real machine-level workspace registry.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env["TK_STATE_DIR"] ??= mkdtempSync(join(tmpdir(), "tk-state-"));
