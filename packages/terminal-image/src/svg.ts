/** SVG → PNG for terminals: the inline-image paths (kitty f=100, OpenTUI's
 * decoder) only take bitmaps, so SVG evidence is rasterized first.
 *
 * No npm dependency: the work is handed to a rasterizer already on the
 * machine — `rsvg-convert` (librsvg) when installed, else `sips` on macOS
 * (ships with the OS). Neither runs SVG scripts or event handlers, and the
 * SVG reaches `rsvg-convert` on stdin (no base URL, so no file references
 * resolve). `null` means "no rasterizer, or it failed": callers show the
 * name-plus-hint fallback instead of an image.
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Shown by the CLI and the TUI when an SVG cannot be rasterized on this machine. */
export const SVG_RASTER_HINT = "no SVG rasterizer — install librsvg (rsvg-convert), or open it in tk web";

const MAX_SVG_BYTES = 8 * 1024 * 1024;
const MIN_WIDTH = 64;
const MAX_WIDTH = 1600;
const MAX_HEIGHT = 4096;
const DEFAULT_WIDTH = 800;
const TIMEOUT_MS = 10_000;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export const isSvgMime = (mime: string): boolean => (mime.split(";")[0] ?? "").trim().toLowerCase() === "image/svg+xml";

const isPng = (bytes: Uint8Array): boolean => bytes.length > PNG_MAGIC.length && PNG_MAGIC.every((byte, index) => bytes[index] === byte);

/**
 * Pixel width to rasterize at: the root `<svg>` `width` (unitless or px), else
 * its `viewBox` width, clamped to 64–1600 so a hostile or tiny document cannot
 * ask for a huge or unreadable bitmap. Unknown → 800.
 */
export const svgRasterWidth = (bytes: Uint8Array): number => {
  const head = Buffer.from(bytes.subarray(0, 4096)).toString("utf8");
  const root = /<svg\b[^>]*>/i.exec(head)?.[0] ?? "";
  const attr = (name: string): string | undefined => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(root)?.[1];
  const width = /^\s*([0-9.]+)\s*(px)?\s*$/i.exec(attr("width") ?? "")?.[1];
  const viewBox = (attr("viewBox") ?? "").trim().split(/[\s,]+/)[2];
  const natural = Number(width ?? viewBox);
  if (!Number.isFinite(natural) || natural <= 0) return DEFAULT_WIDTH;
  return Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, natural)));
};

export interface SvgCommandResult {
  readonly code: number;
  readonly stdout: Uint8Array;
}

/** Runs one rasterizer command; `null` when it cannot be started (not installed) or times out. */
export type SvgCommandRunner = (command: string, args: readonly string[], stdin: Uint8Array | null) => Promise<SvgCommandResult | null>;

export interface SvgRasterIO {
  readonly run: SvgCommandRunner;
  readonly platform: string;
}

const runCommand: SvgCommandRunner = async (command, args, stdin) => {
  try {
    // Bun.spawn throws when the executable is not on PATH: that is "not installed", not an error.
    const child = Bun.spawn([command, ...args], { stdin: stdin === null ? "ignore" : stdin, stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    try {
      const [stdout, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), child.exited]);
      return child.signalCode === null ? { code, stdout: new Uint8Array(stdout) } : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
};

const viaRsvg = async (bytes: Uint8Array, width: number, run: SvgCommandRunner): Promise<Uint8Array | null> => {
  const result = await run("rsvg-convert", ["-f", "png", "-w", String(width), "-h", String(MAX_HEIGHT), "-a"], bytes);
  return result !== null && result.code === 0 && isPng(result.stdout) ? result.stdout : null;
};

/** `sips` only converts file to file, so the SVG goes through a private temp directory. */
const viaSips = async (bytes: Uint8Array, width: number, run: SvgCommandRunner): Promise<Uint8Array | null> => {
  const dir = await mkdtemp(join(tmpdir(), "tk-svg-"));
  try {
    const input = join(dir, "in.svg");
    const output = join(dir, "out.png");
    await writeFile(input, bytes);
    const result = await run("sips", ["-s", "format", "png", "--resampleWidth", String(width), input, "--out", output], null);
    if (result === null || result.code !== 0) return null;
    const png = new Uint8Array(await readFile(output));
    return isPng(png) ? png : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/**
 * Rasterizes SVG bytes to PNG bytes with a system rasterizer, or `null` when
 * none is available / the document does not render. Never throws.
 */
export const rasterizeSvg = async (bytes: Uint8Array, options: { readonly width?: number; readonly io?: Partial<SvgRasterIO> } = {}): Promise<Uint8Array | null> => {
  if (bytes.length === 0 || bytes.length > MAX_SVG_BYTES) return null;
  const run = options.io?.run ?? runCommand;
  const platform = options.io?.platform ?? process.platform;
  const width = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, options.width ?? svgRasterWidth(bytes))));
  try {
    const png = await viaRsvg(bytes, width, run);
    if (png !== null) return png;
    return platform === "darwin" ? await viaSips(bytes, width, run) : null;
  } catch {
    return null;
  }
};
