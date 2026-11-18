import { afterEach, describe, expect, it } from "vitest";
import { inlineImageMode, isSvgMime, kittyImageEscape, osc1337ImageEscape, rasterizeSvg, svgRasterWidth, terminalImageEscape, terminalImageKind, type SvgCommandRunner } from "../src/index.js";

const png = (size = 4): Uint8Array => Uint8Array.from({ length: size }, (_, index) => index % 256);
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

const kittyIO = (): { env: Record<string, string | undefined>; isTTY: boolean } => ({ env: { KITTY_WINDOW_ID: "1" }, isTTY: true });
const ghosttyIO = (): { env: Record<string, string | undefined>; isTTY: boolean } => ({ env: { GHOSTTY_RESOURCES_DIR: "/Applications/Ghostty.app/Contents/Resources" }, isTTY: true });
const itermIO = (): { env: Record<string, string | undefined>; isTTY: boolean } => ({ env: { TERM_PROGRAM: "iTerm.app" }, isTTY: true });

describe("terminalImageKind", () => {
  it.each([
    ["kitty window", kittyIO().env, true, "kitty"],
    ["ghostty", ghosttyIO().env, true, "kitty"],
    ["iterm", itermIO().env, true, "osc1337"],
    ["wezterm", { TERM_PROGRAM: "WezTerm" }, true, "osc1337"],
    ["vscode", { TERM_PROGRAM: "vscode" }, true, "osc1337"],
    ["mintty", { TERM_PROGRAM: "mintty" }, true, "osc1337"],
    ["unknown terminal", {}, true, null],
    ["piped stdout", kittyIO().env, false, null],
  ])("detects %s", (_name, env, isTTY, expected) => {
    expect(terminalImageKind({ env, isTTY })).toBe(expected);
  });
});

describe("kittyImageEscape", () => {
  it("emits a transmit-and-display chunk with the a=T action key", () => {
    const escape = kittyImageEscape(png());
    expect(escape).toBe(`\x1b_Ga=T,f=100,t=d,q=1,m=0;${b64(png())}\x1b\\`);
  });

  it("chunks payloads at 4096 base64 bytes; only the first chunk carries the control keys", () => {
    const bytes = png(9216);
    const parts = kittyImageEscape(bytes).split("\x1b\\").filter((part) => part !== "");
    expect(parts.length).toBe(3);
    expect(parts[0]).toMatch(/^\x1b_Ga=T,f=100,t=d,q=1,m=1;/);
    expect(parts[1]).toMatch(/^\x1b_Gm=1;/);
    expect(parts[2]).toMatch(/^\x1b_Gm=0;/);
    expect(parts.map((part) => part.replace(/^.*;/, "")).join("")).toBe(b64(bytes));
    for (const part of parts) expect(part.replace(/^.*;/, "").length).toBeLessThanOrEqual(4096);
  });
});

describe("osc1337ImageEscape", () => {
  it("emits the inline file escape with base64 name and payload", () => {
    const bytes = png();
    expect(osc1337ImageEscape({ bytes, name: "dot.png" })).toBe(`\x1b]1337;File=${Buffer.from("dot.png").toString("base64")};inline=1;preserveAspectRatio=1:${b64(bytes)}\x1b\\`);
  });
});

describe("terminalImageEscape", () => {
  afterEach(() => { delete process.env["KITTY_WINDOW_ID"]; delete process.env["GHOSTTY_RESOURCES_DIR"]; delete process.env["TERM_PROGRAM"]; });

  const source = (): { bytes: Uint8Array; name: string; mime: string } => ({ bytes: png(), name: "dot.png", mime: "image/png" });

  it("returns null without a supported terminal", () => {
    expect(terminalImageEscape(source(), { env: {}, isTTY: true })).toBeNull();
    expect(terminalImageEscape(source(), { env: kittyIO().env, isTTY: false })).toBeNull();
  });

  it("restricts the kitty path to PNG bytes; other image mimes get null", () => {
    expect(terminalImageEscape({ ...source(), mime: "image/jpeg" }, kittyIO())).toBeNull();
    expect(terminalImageEscape({ ...source(), mime: "image/jpeg" }, itermIO())).toBe(osc1337ImageEscape({ bytes: png(), name: "dot.png" }));
  });

  it("uses kitty on kitty/ghostty and osc1337 on iTerm-style terminals", () => {
    expect(terminalImageEscape(source(), kittyIO())).toBe(kittyImageEscape(png()));
    expect(terminalImageEscape(source(), ghosttyIO())).toBe(kittyImageEscape(png()));
    expect(terminalImageEscape(source(), itermIO())).toBe(osc1337ImageEscape({ bytes: png(), name: "dot.png" }));
  });

  it("falls back to the live process environment and stdout when io is omitted", () => {
    process.env["KITTY_WINDOW_ID"] = "1";
    const descriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
    try {
      expect(terminalImageEscape(source())).toBe(kittyImageEscape(png()));
    } finally {
      if (descriptor === undefined) delete (process.stdout as { isTTY?: boolean }).isTTY;
      else Object.defineProperty(process.stdout, "isTTY", descriptor);
    }
  });
});

describe("inlineImageMode", () => {
  it.each([
    ["png with kitty graphics", { mime: "image/png", isTTY: true, kittyGraphics: true }, "kitty"],
    ["jpeg on a tty without kitty", { mime: "image/jpeg", isTTY: true, kittyGraphics: false }, "blocks"],
    ["png piped (no tty)", { mime: "image/png", isTTY: false, kittyGraphics: true }, null],
    ["pdf is not an image", { mime: "application/pdf", isTTY: true, kittyGraphics: true }, null],
    ["mime case and parameters are tolerated", { mime: "Image/PNG; charset=binary", isTTY: true, kittyGraphics: false }, "blocks"],
  ] as const)("%s", (_label, input, expected) => {
    expect(inlineImageMode(input)).toBe(expected);
  });
});

const svg = (root: string, body = '<rect width="10" height="10" fill="#2f6fed"/>'): Uint8Array => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" ${root}>${body}</svg>`);
const PNG_HEAD = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe("isSvgMime", () => {
  it.each([
    ["image/svg+xml", true],
    ["Image/SVG+XML; charset=utf-8", true],
    ["image/png", false],
    ["text/xml", false],
  ])("%s", (mime, expected) => {
    expect(isSvgMime(mime)).toBe(expected);
  });
});

describe("svgRasterWidth", () => {
  it.each([
    ["viewBox only", 'viewBox="0 0 960 620"', 960],
    ["explicit px width wins", 'width="320px" viewBox="0 0 960 620"', 320],
    ["relative width falls back to the viewBox", 'width="100%" viewBox="0,0,400,300"', 400],
    ["huge documents are capped", 'width="100000" height="100000"', 1600],
    ["tiny icons are raised to a visible width", 'viewBox="0 0 16 16"', 64],
    ["no size at all", "", 800],
  ])("%s", (_label, root, expected) => {
    expect(svgRasterWidth(svg(root))).toBe(expected);
  });
});

describe("rasterizeSvg", () => {
  it("pipes the SVG to rsvg-convert on stdin and returns its PNG", async () => {
    const calls: Array<{ command: string; args: readonly string[]; stdin: Uint8Array | null }> = [];
    const run: SvgCommandRunner = async (command, args, stdin) => { calls.push({ command, args, stdin }); return { code: 0, stdout: PNG_HEAD }; };
    const source = svg('viewBox="0 0 960 620"');
    expect(await rasterizeSvg(source, { io: { run, platform: "linux" } })).toEqual(PNG_HEAD);
    expect(calls).toEqual([{ command: "rsvg-convert", args: ["-f", "png", "-w", "960", "-h", "4096", "-a"], stdin: source }]);
  });

  it("returns null when no rasterizer is installed (non-mac: rsvg-convert only)", async () => {
    const commands: string[] = [];
    const run: SvgCommandRunner = async (command) => { commands.push(command); return null; };
    expect(await rasterizeSvg(svg('viewBox="0 0 10 10"'), { io: { run, platform: "linux" } })).toBeNull();
    expect(commands).toEqual(["rsvg-convert"]);
  });

  it("falls back to sips on macOS, and to null when that fails too", async () => {
    const commands: string[] = [];
    const run: SvgCommandRunner = async (command) => { commands.push(command); return command === "sips" ? { code: 1, stdout: new Uint8Array() } : null; };
    expect(await rasterizeSvg(svg('viewBox="0 0 10 10"'), { io: { run, platform: "darwin" } })).toBeNull();
    expect(commands).toEqual(["rsvg-convert", "sips"]);
  });

  it("rejects output that is not a PNG, a failing exit, and empty input", async () => {
    const garbage: SvgCommandRunner = async () => ({ code: 0, stdout: new TextEncoder().encode("<svg/>") });
    const failing: SvgCommandRunner = async () => ({ code: 1, stdout: PNG_HEAD });
    const never: SvgCommandRunner = async () => { throw new Error("must not run"); };
    expect(await rasterizeSvg(svg(""), { io: { run: garbage, platform: "linux" } })).toBeNull();
    expect(await rasterizeSvg(svg(""), { io: { run: failing, platform: "linux" } })).toBeNull();
    expect(await rasterizeSvg(new Uint8Array(), { io: { run: never, platform: "linux" } })).toBeNull();
  });

  // Real rasterizer, when this machine has one (rsvg-convert, or sips on macOS).
  it("rasterizes a scripted SVG to a real PNG without running it", async () => {
    const png = await rasterizeSvg(svg('viewBox="0 0 320 120" onload="throw 1"', '<rect width="320" height="120" fill="#2f6fed"/><script>throw new Error("ran")</script>'));
    if (png === null) { console.warn("skipped: no SVG rasterizer on this machine"); return; }
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(new DataView(png.buffer, png.byteOffset).getUint32(16)).toBe(320); // IHDR width
  });
});
