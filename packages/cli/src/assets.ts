/**
 * Data files tk ships: the agent skill and the managed instruction-file
 * section. They are imported as text so every build carries them — the
 * bundler inlines the bytes into a `bun build --compile` binary, where the
 * source tree (and so a path next to this module) does not exist, and
 * `bun run` reads the same files from disk at load time. One import is the
 * only source of the content in both, so the hashes stamped on installs
 * (`tk-hash`, the block marker `hash:`) are the same in a binary as in dev.
 */
import skill from "../skills/tasks/SKILL.md" with { type: "text" };
import section from "../templates/agents/tk-section.md" with { type: "text" };

/** The shipped `skills/tasks/SKILL.md`, byte for byte. */
export const SHIPPED_SKILL: string = skill;
/** The shipped `templates/agents/tk-section.md`, byte for byte. */
export const SHIPPED_SECTION: string = section;
