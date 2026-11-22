/**
 * Gate mode: an explicit Approve beside Send and quit, and the machine-readable
 * decision a script reads when the review ends. Copied from plannotator-tui
 * (`crates/plannotator-tui/src/gate.rs`, which copies Plannotator's
 * `annotate --gate`): one review, one decision — `approved` (with or without
 * notes), `annotated`, or `dismissed`.
 *
 * `plugins/claude/hooks/deliver.ts` carries a byte-identical copy of
 * {@link GATE_APPROVED} and {@link approvalMessage} (the plugin is installed on
 * its own); a test pins the two together.
 */

export type GateDecision = "approved" | "annotated" | "dismissed";

/** How a gated review ended; `feedback` is the numbered feedback of the notes it carries. */
export type GateOutcome =
  | { readonly decision: "approved"; readonly feedback: string; readonly count: number }
  | { readonly decision: "annotated"; readonly feedback: string; readonly count: number }
  | { readonly decision: "dismissed" };

/** Plannotator's plaintext approval, byte for byte. */
export const GATE_APPROVED = "The user approved.";

/** What an approval with notes tells the agent (`{context}` is a `File:` line and a blank line, or nothing). */
export const approvalMessage = (feedback: string, context: string): string => {
  const notes = feedback.trimEnd();
  if (notes.trim() === "") return GATE_APPROVED;
  const where = context === "" ? "" : `${context}\n\n`;
  return `# Approved with Notes\n\nThe artifact is approved. The notes below are non-blocking guidance, not a request for another revision.\n\n${where}${notes}\n\nDo not revise or reopen the artifact solely because of these notes unless the user explicitly requests it. Carry the notes into subsequent work where applicable.`;
};

/** Plaintext stdout under `--gate`: the approval message, the feedback, or null for a dismissal or an empty send. */
export const gatePlain = (outcome: GateOutcome, context: string): string | null => {
  if (outcome.decision === "approved") return approvalMessage(outcome.feedback, context);
  if (outcome.decision === "annotated") {
    const text = outcome.feedback.trimEnd();
    return text === "" ? null : text;
  }
  return null;
};

/** The record `--require-approval` and `--result-file` publish: the decision and its feedback, nothing else. */
export const gateStrictRecord = (outcome: GateOutcome): { readonly decision: GateDecision; readonly feedback?: string } => {
  if (outcome.decision === "dismissed") return { decision: "dismissed" };
  if (outcome.decision === "annotated") return { decision: "annotated", feedback: outcome.feedback };
  return outcome.feedback === "" ? { decision: "approved" } : { decision: "approved", feedback: outcome.feedback };
};

/** `--json` without a strict flag: the strict record plus `annotationCount` and the reviewed `target`. */
export const gateJson = (outcome: GateOutcome, target: string): string =>
  JSON.stringify({ ...gateStrictRecord(outcome), ...(outcome.decision === "dismissed" ? {} : { annotationCount: outcome.count }), target });

/** `--require-approval` exits 0 only on approval; otherwise every decision exits 0. */
export const gateExitCode = (outcome: GateOutcome, requireApproval: boolean): number => (requireApproval && outcome.decision !== "approved" ? 1 : 0);

/** The exit code of a failure of the gate itself under a strict flag; never a reviewer outcome. */
export const GATE_ERROR_EXIT = 2;
