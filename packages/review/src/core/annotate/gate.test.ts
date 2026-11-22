import { describe, expect, it } from "bun:test";
import { approvalMessage, GATE_APPROVED, gateExitCode, gateJson, gatePlain, gateStrictRecord, type GateOutcome } from "./gate";

const approved = (feedback: string, count = feedback === "" ? 0 : 1): GateOutcome => ({ decision: "approved", feedback, count });
const annotated: GateOutcome = { decision: "annotated", feedback: "# Annotations on a.md\n\n## Annotation 1\nx\n\n", count: 1 };

describe("gate decisions (plannotator-tui gate.rs)", () => {
  it("prints Plannotator's texts", () => {
    expect(GATE_APPROVED).toBe("The user approved.");
    expect(gatePlain(approved(""), "File: a.md")).toBe("The user approved.");
    expect(gatePlain(approved("notes here"), "File: a.md")).toBe(
      "# Approved with Notes\n\nThe artifact is approved. The notes below are non-blocking guidance, not a request for another revision.\n\nFile: a.md\n\nnotes here\n\nDo not revise or reopen the artifact solely because of these notes unless the user explicitly requests it. Carry the notes into subsequent work where applicable.",
    );
    expect(approvalMessage("notes", "")).not.toContain("File:");
    expect(gatePlain(annotated, "File: a.md")).toBe("# Annotations on a.md\n\n## Annotation 1\nx");
    expect(gatePlain({ decision: "dismissed" }, "")).toBeNull();
    expect(gatePlain({ decision: "annotated", feedback: "", count: 0 }, "")).toBeNull();
  });

  it("the records: strict is decision + feedback; --json adds the count and the target; a bare approval and a dismissal carry no feedback", () => {
    expect(gateStrictRecord(approved(""))).toEqual({ decision: "approved" });
    expect(gateStrictRecord(approved("n"))).toEqual({ decision: "approved", feedback: "n" });
    expect(gateStrictRecord(annotated)).toEqual({ decision: "annotated", feedback: annotated.feedback });
    expect(gateStrictRecord({ decision: "dismissed" })).toEqual({ decision: "dismissed" });
    expect(JSON.parse(gateJson(approved("n"), "/w/a.md"))).toEqual({ decision: "approved", feedback: "n", annotationCount: 1, target: "/w/a.md" });
    expect(JSON.parse(gateJson({ decision: "dismissed" }, "/w/a.md"))).toEqual({ decision: "dismissed", target: "/w/a.md" });
  });

  it("--require-approval exits 0 only on approval", () => {
    expect(gateExitCode(approved(""), true)).toBe(0);
    expect(gateExitCode(annotated, true)).toBe(1);
    expect(gateExitCode({ decision: "dismissed" }, true)).toBe(1);
    expect(gateExitCode(annotated, false)).toBe(0);
  });
});
