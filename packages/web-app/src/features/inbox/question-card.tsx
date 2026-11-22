/**
 * A question as an answer card, copied from Plannotator's `QuestionBlock` ("Card" variant): an eyebrow
 * "Question N of M" with its tags (Stopped, Holds up, then the status: Open / Answered / Skipped), the
 * prompt, the `Stopped:` and `Holds up:` lines and the context, then the choices (radios for one pick,
 * checkboxes for any number) with the description after a dash and a "Recommended" tag on the recommended
 * choice, a recommended answer that is none of the choices as a row of its own, and an always-present
 * "Other…" field; a free-text question has a text box under its Recommended line. The footer: Add note,
 * Skip, and Accept recommended at the right. Picks are a draft until the thread's one Send.
 *
 * Read-only (a sent answer, a closed message): no controls, the answer as it was sent.
 */
import { useId, useState } from "react";
import { cn } from "@/lib/utils";
import { Markdown, inline } from "./markdown";
import { acceptRecommended, draftStatus, pickChoice, recommendedLabels, recommendedText, typeOther, type InboxQuestion, type QuestionDraft } from "./model";

const PILL = "inline-flex h-[18px] select-none items-center gap-1 whitespace-nowrap rounded border px-1.5 text-[10.5px] font-semibold leading-4 tracking-[0.03em]";

type Tone = "rec" | "ok" | "skip" | "open" | "stop" | "hold";
const TONE: Readonly<Record<Tone, string>> = {
  rec: "border-transparent bg-primary/15 text-primary",
  ok: "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  skip: "border-transparent bg-muted text-muted-foreground",
  open: "border-dashed border-border text-muted-foreground",
  stop: "border-transparent bg-red-500/15 text-red-700 dark:text-red-300",
  hold: "border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300",
};

export const Tag = ({ tone, children, title }: { readonly tone: Tone; readonly children: React.ReactNode; readonly title?: string }) => (
  <span className={cn(PILL, TONE[tone])} data-question-tag={tone} title={title}>{children}</span>
);

const Check = () => (
  <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

const FOOT = "whitespace-nowrap rounded-[5px] px-[7px] py-[3px] text-xs hover:bg-muted hover:text-foreground";

interface Props {
  readonly question: InboxQuestion;
  readonly number: number;
  readonly total: number;
  readonly draft: QuestionDraft;
  readonly onDraft: (next: QuestionDraft) => void;
  /** Answered or closed: drawn as sent, no controls. `sent` is the answer as the agent received it. */
  readonly readOnly?: boolean;
  readonly sent?: readonly string[] | string | undefined;
}

export const QuestionCard = ({ question, number, total, draft, onDraft, readOnly = false, sent }: Props) => {
  const promptId = useId();
  const group = useId();
  const [noteOpen, setNoteOpen] = useState(draft.note !== "");
  const recommended = recommendedLabels(question);
  const suggestion = recommendedText(question);
  const shown: QuestionDraft = readOnly
    ? { picks: Array.isArray(sent) ? sent : [], other: typeof sent === "string" ? sent : "", note: "", skipped: false }
    : draft;
  const status = readOnly ? (sent === undefined ? "open" : "answered") : draftStatus(draft);
  const inputType = question.kind === "multi" ? "checkbox" : "radio";
  const suggestionPicked = suggestion !== null && shown.other === suggestion && shown.picks.length === 0;
  // As Plannotator: Accept recommended is offered until the card already holds exactly the recommended answer.
  const accepted = acceptRecommended(question, draft);
  const holdsRecommended = accepted.other === draft.other && accepted.picks.length === draft.picks.length && accepted.picks.every((pick) => draft.picks.includes(pick));
  const canAccept = !readOnly && question.recommended !== undefined && !holdsRecommended;
  const eyebrow = total > 1 ? `Question ${number} of ${total}` : "Question";

  return (
    <fieldset
      className={cn(
        "relative my-4 min-w-0 rounded-[10px] border bg-background/60 px-3.5 pb-2.5 pt-3",
        status === "answered" ? "border-primary/45" : "border-border",
      )}
      data-testid="question-card"
      data-question-key={question.key}
      data-question-status={status}
      aria-labelledby={promptId}
      aria-disabled={readOnly || undefined}
    >
      <div className="mb-1.5 flex select-none items-center gap-2">
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">{eyebrow}</span>
        <span className="ml-auto inline-flex flex-wrap items-center justify-end gap-1">
          {question.stopped !== undefined ? <Tag tone="stop" title={`Stopped: ${question.stopped}`}>Stopped</Tag> : null}
          {question.holdsUp !== undefined ? <Tag tone="hold" title={`Holds up: ${question.holdsUp}`}>Holds up</Tag> : null}
          {status === "answered" ? <Tag tone="ok"><Check />{readOnly ? "Sent" : "Answered"}</Tag> : status === "skipped" ? <Tag tone="skip">Skipped</Tag> : <Tag tone="open">Open</Tag>}
        </span>
      </div>

      <p id={promptId} className="m-0 text-[15px] font-semibold leading-[1.45]" data-question-part="prompt">{inline(question.prompt)}</p>
      {question.stopped !== undefined || question.holdsUp !== undefined ? (
        <div className="mt-1 text-[13px] leading-[1.5] text-muted-foreground" data-question-part="waits">
          {question.stopped !== undefined ? <div><b className="text-red-700 dark:text-red-300">Stopped:</b> {inline(question.stopped)}</div> : null}
          {question.holdsUp !== undefined ? <div><b className="text-amber-700 dark:text-amber-300">Holds up:</b> {inline(question.holdsUp)}</div> : null}
        </div>
      ) : null}
      {question.context !== undefined ? <Markdown text={question.context} className="doc-html mt-1 text-[13px] text-muted-foreground" /> : null}

      {question.kind === "text" ? (
        <>
          {question.recommended !== undefined && status !== "answered" ? (
            <div className="mt-2 text-[12.5px] text-muted-foreground" data-question-suggested=""><Tag tone="rec">Recommended</Tag> {inline(question.recommended)}</div>
          ) : null}
          <textarea
            className={cn("mt-2.5 block min-h-[74px] w-full resize-y rounded-[7px] border border-border bg-background px-2.5 py-2 text-[13.5px] outline-none placeholder:text-muted-foreground/70 focus:border-ring focus:ring-1 focus:ring-ring", shown.skipped && "opacity-55")}
            aria-labelledby={promptId}
            placeholder={readOnly ? "" : "Type your answer…"}
            value={shown.other}
            onChange={(event) => onDraft(typeOther(question, draft, event.target.value))}
            disabled={readOnly}
          />
        </>
      ) : (
        <div className={cn("mt-2.5 grid gap-0.5", shown.skipped && "opacity-55")} role={inputType === "radio" ? "radiogroup" : "group"} aria-labelledby={promptId}>
          {(question.choices ?? []).map((choice) => {
            const checked = shown.picks.includes(choice.label);
            return (
              <label
                key={choice.label}
                className={cn("flex items-start gap-2.5 rounded-[7px] px-[9px] py-1.5 transition-colors", readOnly ? "cursor-default" : "cursor-pointer hover:bg-muted/60", checked && "bg-primary/12 hover:bg-primary/12")}
                data-question-option=""
              >
                <input
                  type={inputType}
                  name={group}
                  checked={checked}
                  onChange={(event) => onDraft(pickChoice(question, draft, choice.label, event.target.checked))}
                  className="mt-[3px] h-[15px] w-[15px] shrink-0 cursor-pointer accent-[var(--primary)] disabled:cursor-default"
                  disabled={readOnly}
                />
                <span className="min-w-0 flex-1 text-[13.5px] leading-[1.45]" data-question-part="choice">
                  <span className="font-[550]">{inline(choice.label)}</span>
                  {choice.description !== undefined ? <span className="text-muted-foreground"> — {inline(choice.description)}</span> : null}
                  {recommended.includes(choice.label) ? <> <Tag tone="rec">Recommended</Tag></> : null}
                  {choice.settled === true ? <> <Tag tone="ok"><Check />Settled</Tag></> : null}
                </span>
              </label>
            );
          })}
          {suggestion !== null ? (
            <label className={cn("flex items-start gap-2.5 rounded-[7px] px-[9px] py-1.5", readOnly ? "cursor-default" : "cursor-pointer hover:bg-muted/60", suggestionPicked && "bg-primary/12")} data-question-suggested="">
              <input
                type={inputType}
                name={group}
                checked={suggestionPicked}
                onChange={(event) => onDraft(event.target.checked ? acceptRecommended(question, draft) : { ...draft, other: "" })}
                className="mt-[3px] h-[15px] w-[15px] shrink-0 cursor-pointer accent-[var(--primary)]"
                disabled={readOnly}
              />
              <span className="min-w-0 flex-1 text-[13.5px] leading-[1.45]"><span className="font-[550]">{inline(suggestion)}</span> <Tag tone="rec">Recommended</Tag></span>
            </label>
          ) : null}
          {!readOnly || (shown.other !== "" && !suggestionPicked) ? (
            <div className="flex items-center gap-2.5 rounded-[7px] px-[9px] py-[5px]">
              <span
                aria-hidden="true"
                className={cn(
                  "grid h-[15px] w-[15px] shrink-0 select-none place-items-center border-[1.5px] text-[11px] leading-none",
                  question.kind === "multi" ? "rounded-[3px]" : "rounded-full",
                  shown.other.trim() !== "" && !suggestionPicked ? "border-solid border-primary bg-primary text-primary-foreground" : "border-dashed border-border text-muted-foreground",
                )}
              >
                {shown.other.trim() !== "" && !suggestionPicked ? <Check /> : "+"}
              </span>
              <textarea
                rows={1}
                value={suggestionPicked ? "" : shown.other}
                onChange={(event) => onDraft(typeOther(question, draft, event.target.value))}
                disabled={readOnly}
                placeholder={readOnly ? "" : "Other…"}
                aria-label={`Other answer to question ${number}`}
                data-question-other=""
                className="min-w-0 flex-1 resize-none border-0 border-b border-transparent bg-transparent py-[3px] text-[13.5px] outline-none placeholder:text-muted-foreground/70 focus:border-ring"
              />
            </div>
          ) : null}
        </div>
      )}

      {noteOpen && !readOnly ? (
        <div className="mt-2">
          <p className="mb-1 ml-0.5 select-none text-[10.5px] font-semibold uppercase tracking-[0.07em] text-muted-foreground">Note</p>
          <textarea
            className="block min-h-[54px] w-full resize-y rounded-[7px] border border-border bg-background px-2.5 py-2 text-[13.5px] outline-none placeholder:text-muted-foreground/70 focus:border-ring focus:ring-1 focus:ring-ring"
            aria-label={`Note on question ${number}`}
            placeholder="Context for the agent…"
            value={draft.note}
            onChange={(event) => onDraft({ ...draft, note: event.target.value })}
          />
        </div>
      ) : null}

      {!readOnly ? (
        <div className="mt-2 flex select-none flex-wrap items-center gap-1 border-t border-border/60 pt-1.5">
          <button type="button" onClick={() => setNoteOpen(!noteOpen)} aria-expanded={noteOpen} className={cn(FOOT, noteOpen ? "text-foreground" : "text-muted-foreground")}>{noteOpen ? "Hide note" : "Add note"}</button>
          <button type="button" onClick={() => onDraft(draft.skipped ? { ...draft, skipped: false } : { ...draft, picks: [], other: "", skipped: true })} aria-pressed={draft.skipped} className={cn(FOOT, draft.skipped ? "text-foreground" : "text-muted-foreground")}>{draft.skipped ? "Unskip" : "Skip"}</button>
          {canAccept ? (
            <button type="button" onClick={() => onDraft(acceptRecommended(question, draft))} className="ml-auto whitespace-nowrap rounded-md border border-primary/45 bg-primary/10 px-2.5 py-[3px] text-[12.5px] font-medium text-primary hover:bg-primary/20">
              Accept recommended
            </button>
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
};
