import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, basename, resolve } from 'node:path';
import type { BlobMeta, Issue, IssueBlobAttachment } from '@tasks/domain';
import { EVIDENCE_KIND_KEY, evidenceKindProblem, isBlobAttachment, parseEvidenceKind, parseEvidenceRef } from '@tasks/domain';
import { ensureLfsAttributes, guessMime, newBlobId, openBlobStore, readWorkspaceConfig } from '@tasks/workspace';
import { err, ok, type IssueUnitOfWork, type Result } from '@tasks/application';
import type { SurfaceStore } from '../store.js';
import { getOrThrow } from '../store.js';
import { MessageError, type SurfaceError } from '../errors.js';

/** Workspace paths the blob ops need; both CLI and SurfaceStore can supply these. */
export interface BlobContext {
  readonly root: string;
  readonly tasksDir: string;
}

/**
 * Blob-backed attachment operations. Bytes go to the configured blob backend
 * (fs default / s3 / postgres); the issue stores only `{kind, id, name, mime,
 * size, sha256}` refs, so they round-trip every storage adapter unchanged.
 * An evidence blob may also carry a kind (`mock` / `before` / `after`) in its
 * ref's `metadata.evidence_kind`.
 *
 * Replace semantics are slug identity: re-attaching a file whose display name
 * matches an existing entry of the same kind reuses its blob id — the file
 * content is replaced in place, no duplicates accumulate.
 */
const isFile = async (path: string): Promise<boolean> => {
  try { return (await stat(path)).isFile(); } catch { return false; }
};

/**
 * Evidence given as content instead of a file on disk (stdin, the
 * `issue.attachEvidence` verb). `name` is the display name — the slug identity
 * a later attach with the same name replaces — and drives mime detection
 * exactly as a file's basename does.
 */
export interface NamedContent {
  readonly name: string;
  readonly bytes: Uint8Array;
}
/** One item to ingest: a file path (string) or named content. */
export type BlobSource = string | NamedContent;

/** Per-call options of an evidence attach. */
export interface EvidenceOptions {
  /**
   * Evidence kind (`mock` | `before` | `after`) recorded on every blob of the
   * call, as `metadata.evidence_kind`. Anything else fails the call before a
   * byte is stored. Omitted: a replaced blob keeps the kind it had, a new one
   * has none.
   */
  readonly kind?: string | undefined;
}

/** A display name must be a bare file name: no directory part, not `.`/`..`, no control characters. */
export const blobNameProblem = (name: string): string | null => {
  if (name.trim() === '') return 'evidence name is empty';
  if (name.includes('/') || name.includes('\\')) return `evidence name must be a bare file name, not a path: ${name}`;
  if (name === '.' || name === '..') return `evidence name is not a file name: ${name}`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'evidence name contains control characters';
  return null;
};

interface ResolvedSource { readonly label: string; readonly name: string; readonly read: () => Promise<Uint8Array> }

const attachBlobsCore = async (uow: IssueUnitOfWork, ctx: BlobContext, id: string, sources: readonly BlobSource[], kind: IssueBlobAttachment['kind'], options: EvidenceOptions = {}): Promise<Result<Issue>> => {
  const issue = await getOrThrow(uow, id);
  if (sources.length === 0) return err({ kind: 'validation', message: 'attach requires at least one file' });
  const evidenceKind = options.kind === undefined ? null : parseEvidenceKind(options.kind);
  if (options.kind !== undefined && evidenceKind === null) return err({ kind: 'validation', message: `nothing attached; ${evidenceKindProblem(options.kind)}` });
  // Validate the whole batch before storing anything: every path must exist,
  // every content name must be a bare file name, and display names must be
  // unique, or one would silently replace another.
  const resolved: ResolvedSource[] = [];
  const missing: string[] = [];
  for (const source of sources) {
    if (typeof source === 'string') {
      const path = isAbsolute(source) ? source : resolve(ctx.root, source);
      if (!(await isFile(path))) missing.push(source);
      resolved.push({ label: source, name: basename(path), read: async () => new Uint8Array(await readFile(path)) });
    } else {
      const problem = blobNameProblem(source.name);
      if (problem !== null) return err({ kind: 'validation', message: `nothing attached; ${problem}` });
      resolved.push({ label: source.name, name: source.name, read: async () => source.bytes });
    }
  }
  if (missing.length > 0) return err({ kind: 'validation', message: `nothing attached; not a readable file: ${missing.join(', ')}` });
  const seen = new Map<string, string>();
  const clashes: string[] = [];
  for (const entry of resolved) {
    const first = seen.get(entry.name);
    if (first !== undefined) clashes.push(`${first} and ${entry.label} (both "${entry.name}")`);
    else seen.set(entry.name, entry.label);
  }
  if (clashes.length > 0) return err({ kind: 'validation', message: `nothing attached; evidence names must be unique per call: ${clashes.join('; ')}` });
  const config = await readWorkspaceConfig(ctx.tasksDir);
  const blobs = await openBlobStore({ tasksDir: ctx.tasksDir, config });
  if ((config.attachments?.store ?? 'fs') === 'fs' && (config.attachments?.lfs ?? true)) {
    await ensureLfsAttributes(ctx.root);
  }
  const byName = new Map<string, IssueBlobAttachment>();
  for (const { name, read } of resolved) {
    const bytes = await read();
    const prior = issue.attachments.find((attachment): attachment is IssueBlobAttachment => isBlobAttachment(attachment) && attachment.kind === kind && attachment.name === name);
    const meta = await blobs.put(bytes, { id: prior?.id ?? newBlobId(), name, mime: guessMime(name) });
    // A replaced blob keeps the kind it had unless this call names one.
    const priorKind = prior === undefined ? null : parseEvidenceKind(prior.metadata[EVIDENCE_KIND_KEY]);
    const tag = evidenceKind ?? priorKind;
    byName.set(name, { kind, id: meta.id, name: meta.name, mime: meta.mime, size: meta.size, sha256: meta.sha256, metadata: tag === null ? {} : { [EVIDENCE_KIND_KEY]: tag }, wireUnknown: {} });
  }
  const replaced = new Set(byName.keys());
  const keep = issue.attachments.filter(attachment => !(isBlobAttachment(attachment) && attachment.kind === kind && replaced.has(attachment.name)));
  const next: Issue = { ...issue, attachments: [...keep, ...byName.values()], updatedAt: new Date() };
  const saved = await uow.save(next);
  if (!saved.ok) return saved;
  return ok(next);
};

/** Remove a blob entry by blob id or exact display name; deletes the stored bytes too. Path attachments are unaffected. */
const detachBlobCore = async (uow: IssueUnitOfWork, ctx: BlobContext, id: string, ref: string): Promise<Result<Issue>> => {
  const issue = await getOrThrow(uow, id);
  const target = issue.attachments.find((attachment): attachment is IssueBlobAttachment => isBlobAttachment(attachment) && (attachment.id === ref || attachment.name === ref));
  if (target === undefined) return ok(issue);
  const config = await readWorkspaceConfig(ctx.tasksDir);
  const blobs = await openBlobStore({ tasksDir: ctx.tasksDir, config });
  await blobs.delete(target.id);
  const next: Issue = { ...issue, attachments: issue.attachments.filter(attachment => attachment !== target), updatedAt: new Date() };
  const saved = await uow.save(next);
  if (!saved.ok) return saved;
  return ok(next);
};

/** A stored blob with its bytes; served to renderers that display evidence inline. */
export interface BlobContent {
  readonly meta: BlobMeta;
  readonly bytes: Uint8Array;
}

/** Resolve an issue attachment to a blob entry by ref (bare `ev-…` id or exact name); null when absent. */
const resolveBlobAttachment = (issue: Issue, ref: string): IssueBlobAttachment | null =>
  issue.attachments.find((attachment): attachment is IssueBlobAttachment => isBlobAttachment(attachment) && (attachment.id === ref || attachment.name === ref)) ?? null;

/** Attach files (paths) or named content as evidence entries (`tk attach`, `issue.attachEvidence`). */
export const attachEvidence = (store: SurfaceStore, id: string, paths: readonly BlobSource[], options: EvidenceOptions = {}): BlobAttach => store.transact(async (uow) => unwrapBlob(await attachBlobsCore(uow, { root: store.root, tasksDir: store.tasksDir }, id, paths, 'evidence', options)));

/** Attach files as inline-comment images (`tk comment --image`, ingest rewrites). */
export const attachInline = (store: SurfaceStore, id: string, paths: readonly string[]) => store.transact(async (uow) => unwrapBlob(await attachBlobsCore(uow, { root: store.root, tasksDir: store.tasksDir }, id, paths, 'inline')));

/** Remove a blob entry; no-op when absent. */
export const detachBlob = (store: SurfaceStore, id: string, ref: string): BlobDetach => store.transact(async (uow) => unwrapBlob(await detachBlobCore(uow, { root: store.root, tasksDir: store.tasksDir }, id, ref)));

/** Evidence read outcome: bytes + metadata, or null when the ref or stored bytes are unknown. */
export type EvidenceRead = Promise<Result<BlobContent | null, SurfaceError>>;

/** Blob detach outcome: the updated issue (attachment entry + bytes removed; comment text untouched), or a surface error. */
export type BlobDetach = Promise<Result<Issue, SurfaceError>>;

/** Evidence attach outcome: the updated issue with the new or replaced blob entries, or a surface error. */
export type BlobAttach = Promise<Result<Issue, SurfaceError>>;

/** Read blob bytes + metadata for one attachment ref (`evidence:<id>`, bare id, or name) within an open transaction; null when the entry or bytes are unknown. */
export const evidenceReadUow = async (uow: IssueUnitOfWork, ctx: BlobContext, id: string, ref: string): Promise<BlobContent | null> => {
  const issue = await getOrThrow(uow, id);
  const bare = parseEvidenceRef(ref) ?? ref;
  const attachment = resolveBlobAttachment(issue, bare);
  if (attachment === null) return null;
  const config = await readWorkspaceConfig(ctx.tasksDir);
  const blobs = await openBlobStore({ tasksDir: ctx.tasksDir, config });
  const meta = await blobs.meta(attachment.id);
  if (meta === null) return null;
  const bytes = await blobs.read(attachment.id);
  return bytes === null ? null : { meta, bytes };
};

/** Read stored blob bytes + metadata for an evidence ref (`evidence:<id>`, bare id, or name); null when the entry or bytes are unknown. Read-only. */
export const evidenceRead = (store: SurfaceStore, id: string, ref: string): EvidenceRead =>
  store.transact(async (uow) => evidenceReadUow(uow, { root: store.root, tasksDir: store.tasksDir }, id, ref));

const unwrapBlob = (outcome: Result<Issue>): Issue => {
  if (!outcome.ok) throw new MessageError(outcome.error.kind === 'validation' ? outcome.error.message : 'blob operation failed');
  return outcome.value;
};

/** Uow-level forms for CLI-style callers that already hold a transaction. */
export const attachEvidenceUow = async (uow: IssueUnitOfWork, ctx: BlobContext, id: string, paths: readonly BlobSource[], options: EvidenceOptions = {}): Promise<Issue> => {
  const outcome = await attachBlobsCore(uow, ctx, id, paths, 'evidence', options);
  return unwrapBlob(outcome);
};
export const detachBlobUow = async (uow: IssueUnitOfWork, ctx: BlobContext, id: string, ref: string): Promise<Issue> => unwrapBlob(await detachBlobCore(uow, ctx, id, ref));
