/**
 * Recording lookup for the viewer, plus audio streaming.
 *
 * 404 vs 410 (PLAN amendment 9): one DB query looks up the id in recordings AND the
 * deleted_recordings tombstones, then RBAC is applied. Unknown ids, unauthorized users
 * and not-yet-uploaded recordings all get the same 404; only users who would have been
 * authorized learn that a recording expired (410).
 */
import type { Response } from 'express';
import { canAccessRecording } from '../../shared/auth/access.js';
import { unwrapDataKey } from '../../shared/crypto/envelope.js';
import { isUuid } from '../../shared/crypto/ids.js';
import type { Keyring } from '../../shared/crypto/keyring.js';
import { EncryptedFile } from '../../shared/crypto/segmentedGcm.js';
import type { Db } from '../../shared/db.js';
import type { Logger } from '../../shared/logger.js';
import { resolveRecordingPath } from '../../shared/storage/paths.js';
import type { AuthContext } from '../middleware/auth.js';
import type { Recording } from '../../generated/prisma/client.js';

export type Resolution =
  | { kind: 'ok'; rec: Recording & { agent: { displayName: string } } }
  | { kind: 'gone' }
  | { kind: 'not_found' };

interface LookupRow {
  agentId: string;
  supervisorId: string | null;
  deleted: boolean;
}

export async function resolveForViewer(
  db: Db,
  rawId: string,
  actor: AuthContext,
): Promise<Resolution> {
  // Malformed ids still cost one query, keeping a single code path.
  const id = isUuid(rawId) ? rawId.toLowerCase() : '00000000-0000-0000-0000-000000000000';
  const rows = await db.$queryRaw<LookupRow[]>`
    SELECT r."agentId", a."supervisorId", false AS deleted
      FROM recordings r JOIN agents a ON a.id = r."agentId"
     WHERE r.id = ${id}::uuid AND r.status <> 'INIT'
    UNION ALL
    SELECT d."agentId", a."supervisorId", true AS deleted
      FROM deleted_recordings d LEFT JOIN agents a ON a.id = d."agentId"
     WHERE d.id = ${id}::uuid
    LIMIT 1`;
  const row = rows[0];
  if (!row || !isUuid(rawId)) return { kind: 'not_found' };
  if (!canAccessRecording(actor, { agentId: row.agentId, ownerSupervisorId: row.supervisorId })) {
    return { kind: 'not_found' };
  }
  if (row.deleted) return { kind: 'gone' };
  const rec = await db.recording.findUnique({
    where: { id },
    include: { agent: { select: { displayName: true } } },
  });
  // Deleted between the two queries (retention): treat as expired for this authorized user.
  return rec ? { kind: 'ok', rec } : { kind: 'gone' };
}

export type ByteRange = { start: number; end: number };

/**
 * Parse a single "bytes=" range. Returns null when there is no Range header and
 * 'invalid' for anything unsatisfiable, malformed or multi-range (416).
 */
export function parseRange(header: string | undefined, size: number): ByteRange | null | 'invalid' {
  if (header === undefined) return null;
  const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header.trim());
  if (!m || size <= 0) return 'invalid';
  const [, a = '', b = ''] = m;
  if (a === '' && b === '') return 'invalid';
  let start: number;
  let end: number;
  if (a === '') {
    const suffix = Number(b);
    if (suffix === 0) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === '' ? size - 1 : Math.min(Number(b), size - 1);
  }
  if (start >= size || start > end) return 'invalid';
  return { start, end };
}

/**
 * Stream decrypted audio. Each 64 KiB segment is authenticated before any of its bytes
 * are written; a failure aborts the response. Nothing is written to disk.
 */
export async function streamAudio(
  res: Response,
  rec: Recording,
  range: ByteRange | null,
  deps: { keyring: Keyring; dataDir: string; logger: Logger },
): Promise<void> {
  if (!rec.filePath || !rec.keyId || !rec.wrappedDataKey) throw new Error('recording has no file');
  const dataKey = unwrapDataKey(rec.wrappedDataKey, deps.keyring.get(rec.keyId), rec.keyId, rec.id);
  let file: EncryptedFile;
  try {
    file = await EncryptedFile.open(resolveRecordingPath(deps.dataDir, rec.filePath), {
      dataKey,
      recordingId: rec.id,
      expectedSize: rec.fileSize,
    });
  } catch (err) {
    dataKey.fill(0);
    throw err;
  }

  const size = file.plaintextSize;
  const { start, end } = range ?? { start: 0, end: size - 1 };
  res.status(range ? 206 : 200);
  res.setHeader('Content-Type', rec.mimeType);
  res.setHeader('Content-Length', String(end - start + 1));
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);

  const stream = file.createReadStream(start, end);
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      // The file reads with this key buffer until the stream ends; wipe it only now.
      dataKey.fill(0);
      void file.close().finally(resolve);
    };
    stream.on('error', (err) => {
      deps.logger.error({ recordingId: rec.id, err: err.name }, 'audio stream failed');
      res.destroy();
      done();
    });
    res.on('close', () => {
      stream.destroy();
      done();
    });
    stream.on('end', done);
    stream.pipe(res);
  });
}
