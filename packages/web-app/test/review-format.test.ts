import { describe, expect, it } from "vitest";
import { age, displayBody, evidenceThreadsOf, fmtSize, patchHash, threadCounts, threadStatus } from "../src/review/format";
import { thread } from "./helpers";

describe("review format rules", () => {
  it("strips the [review …] prefix a stored comment carries", () => {
    expect(displayBody("[review new:2] rename this")).toBe("rename this");
    expect(displayBody("[review reply] ok")).toBe("ok");
    expect(displayBody("plain [review x] inside")).toBe("plain [review x] inside");
  });

  it("counts open + sent as open, resolved as a tick, dismissed as neither; legacy threads fall back to resolved", () => {
    const threads = [thread({ status: "open" }), thread({ status: "sent" }), thread({ status: "resolved" }), thread({ status: "dismissed" })] as never[];
    expect(threadCounts(threads)).toEqual({ open: 2, resolved: 1 });
    expect(threadStatus({ resolved: true } as never)).toBe("resolved");
  });

  it("finds the threads pinned to one evidence item by id or by stored location", () => {
    const a = thread({ id: "a", evidenceId: "ev-aaaaaa", filePath: "evidence:ev-aaaaaa" });
    const b = thread({ id: "b", filePath: "evidence:ev-aaaaaa" });
    const c = thread({ id: "c", filePath: "a.txt" });
    expect(evidenceThreadsOf([a, b, c] as never[], "ev-aaaaaa").map((t) => t.id)).toEqual(["a", "b"]);
  });

  it("age and size formats", () => {
    expect(age(new Date().toISOString())).toBe("just now");
    expect(age(new Date(Date.now() - 5 * 60_000).toISOString())).toBe("5m");
    expect(age(new Date(Date.now() - 3 * 3_600_000).toISOString())).toBe("3h");
    expect(age(new Date(Date.now() - 2 * 86_400_000).toISOString())).toBe("2d");
    expect(fmtSize(10)).toBe("10 B");
    expect(fmtSize(2048)).toBe("2.0 KB");
    expect(fmtSize(3 * 1048576)).toBe("3.0 MB");
  });

  it("the patch hash is content-derived", () => {
    expect(patchHash("a")).toBe(patchHash("a"));
    expect(patchHash("a")).not.toBe(patchHash("b"));
  });
});
