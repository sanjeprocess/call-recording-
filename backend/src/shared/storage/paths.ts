/**
 * The ONLY place file paths are built. Inputs are validated ids (UUIDs, key ids,
 * integer chunk indexes), never raw client strings, and every result is checked to
 * resolve inside its root directory.
 *
 * Layout under DATA_DIR:
 *   tmp/<recordingId>/<index>.part              uploaded chunks (until complete/abort/cleanup)
 *   <agentId>/<yyyy>/<mm>/<recordingId>.enc     encrypted recordings
 */
import path from 'node:path';
import { MAX_TOTAL_CHUNKS } from '../constants.js';
import { assertKeyId, normalizeUuid } from '../crypto/ids.js';

export const TMP_DIR_NAME = 'tmp';

export class UnsafePathError extends Error {
  constructor() {
    super('unsafe path');
    this.name = 'UnsafePathError';
  }
}

/** Join `parts` under `root` and assert the result stays strictly inside `root`. */
export function within(root: string, ...parts: string[]): string {
  const base = path.resolve(root);
  const full = path.resolve(base, ...parts);
  if (!full.startsWith(base + path.sep)) throw new UnsafePathError();
  return full;
}

export function chunkRoot(dataDir: string): string {
  return within(dataDir, TMP_DIR_NAME);
}

export function chunkDir(dataDir: string, recordingId: string): string {
  return within(dataDir, TMP_DIR_NAME, normalizeUuid(recordingId));
}

export function assertChunkIndex(index: number): number {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_TOTAL_CHUNKS) {
    throw new UnsafePathError();
  }
  return index;
}

export function chunkPath(dataDir: string, recordingId: string, index: number): string {
  return within(chunkDir(dataDir, recordingId), `${assertChunkIndex(index)}.part`);
}

/** Parse a chunk file name ("12.part") back to its index, or null for anything else. */
export function chunkIndexFromName(name: string): number | null {
  const m = /^(0|[1-9][0-9]{0,2})\.part$/.exec(name);
  if (!m?.[1]) return null;
  const i = Number(m[1]);
  return i < MAX_TOTAL_CHUNKS ? i : null;
}

const REL_RE =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(\d{4})\/(0[1-9]|1[0-2])\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.enc$/;

/** Relative path stored in recordings.filePath (always "/" separated). */
export function recordingRelPath(agentId: string, createdAt: Date, recordingId: string): string {
  const yyyy = String(createdAt.getUTCFullYear()).padStart(4, '0');
  const mm = String(createdAt.getUTCMonth() + 1).padStart(2, '0');
  return `${normalizeUuid(agentId)}/${yyyy}/${mm}/${normalizeUuid(recordingId)}.enc`;
}

/** Resolve a stored relative path. Rejects anything not produced by recordingRelPath. */
export function resolveRecordingPath(dataDir: string, relPath: string): string {
  if (!REL_RE.test(relPath)) throw new UnsafePathError();
  return within(dataDir, ...relPath.split('/'));
}

export function keyFilePath(keysDir: string, keyId: string): string {
  return within(keysDir, `${assertKeyId(keyId)}.key`);
}
