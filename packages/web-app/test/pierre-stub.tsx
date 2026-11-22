/** jsdom has no custom-element shadow rendering for @pierre/diffs: a stand-in with the same props contract. */
import type { ReactNode } from "react";

interface Annotation { side?: string; lineNumber: number; metadata: unknown }
interface DiffProps {
  fileDiff?: { name: string; hunks: { hunkSpecs?: string }[] };
  file?: { name: string; contents: string };
  lineAnnotations?: Annotation[];
  renderAnnotation?: (a: Annotation) => ReactNode;
  options?: { disableLineNumbers?: boolean; onLineClick?: (p: { lineNumber: number; annotationSide: "deletions" | "additions" }) => void };
  edit?: boolean;
}

export const FileDiff = ({ fileDiff, lineAnnotations = [], renderAnnotation, options, edit }: DiffProps) => (
  <div data-testid="file-diff" data-file={fileDiff?.name} data-edit={edit ? "1" : "0"} data-numbers={options?.disableLineNumbers ? "off" : "on"}>
    <button onClick={() => options?.onLineClick?.({ lineNumber: 2, annotationSide: "additions" })}>line 2 new</button>
    <button onClick={() => options?.onLineClick?.({ lineNumber: 5, annotationSide: "deletions" })}>line 5 old</button>
    {lineAnnotations.map((a) => <div key={`${a.side}:${a.lineNumber}`}>{renderAnnotation?.(a)}</div>)}
  </div>
);

export const File = ({ file, lineAnnotations = [], renderAnnotation, options }: DiffProps) => (
  <div data-testid="code-file" data-file={file?.name}>
    <button onClick={() => options?.onLineClick?.({ lineNumber: 3, annotationSide: "additions" })}>code line 3</button>
    {lineAnnotations.map((a) => <div key={a.lineNumber}>{renderAnnotation?.(a)}</div>)}
  </div>
);

export const EditProvider = ({ children }: { children: ReactNode }) => <>{children}</>;
