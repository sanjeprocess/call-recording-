/**
 * Resumable chunked upload + encrypted storage.
 *
 * Chunks land in DATA_DIR/tmp/<id>/ (0600 files in 0700 dirs, on the encrypted volume).
 * `complete` streams them through a SHA-256 hasher and the segmented-GCM encryptor into
 * a temp file, verifies hash and size, renames it into place, then in ONE transaction
 * marks the recording UPLOADED, enqueues the WorkHub24 job and writes the audit entry.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { CallDirection, RecordingStatus } from '../../generated/prisma/enums.js';
import type { Recording } from '../../generated/prisma/client.js';
import { canAccessRecording } from '../../shared/auth/access.js';
import { writeAudit, type AuditContext } from '../../shared/audit.js';
import { CHUNK_SIZE, type AllowedMimeType } from '../../shared/constants.js';
import { generateDataKey, wrapDataKey } from '../../shared/crypto/envelope.js';
import type { Keyring } from '../../shared/crypto/keyring.js';
import { EncryptStream, NONCE_PREFIX_BYTES } from '../../shared/crypto/segmentedGcm.js';
import type { Db } from '../../shared/db.js';
import type { JobQueue } from '../../shared/queue.js';
import type { DiskUsage } from '../../shared/storage/disk.js';
import {
  chunkDir,
  chunkIndexFromName,
  chunkPath,
  recordingRelPath,
  resolveRecordingPath,
} from '../../shared/storage/paths.js';
import type { AuthContext } from '../middleware/auth.js';
import { AppError, Errors } from '../errors.js';

export interface InitInput {
  recordingId: string;
  mimeType: AllowedMimeType;
  fileSize: number;
  totalChunks: number;
  sha256: string;
  phoneNumber?: string | undefined;
  direction?: CallDirection | undefined;
  startTime?: Date | undefined;
  durationSec?: number | undefined;
  contactName?: string | undefined;
  consentNotified?: boolean | undefined;
}

export interface UploadState {
  recordingId: string;
  status: RecordingStatus;
  chunkSize: number;
  totalChunks: number;
  receivedChunks: number[];
  missingChunks: number[];
}

export interface UploadDeps {
  db: Db;
  keyring: Keyring;
  queue: JobQueue;
  dataDir: string;
  minFreeDiskPercent: number;
  retentionDays: number;
  diskUsage: (dir: string) => Promise<DiskUsage>;
}

type RecordingWithOwner = Recording & { agent: { supervisorId: string | null } };

/** Expected byte size of chunk `index`. */
export function expectedChunkSize(fileSize: number, totalChunks: number, index: number): number {
  return index < totalChunks - 1 ? CHUNK_SIZE : fileSize - CHUNK_SIZE * (totalChunks - 1);
}

/** Counts bytes and fails once more than `max` arrive. */
class ByteLimit extends Transform {
  bytes = 0;
  constructor(private readonly max: number) {
    super();
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback): void {
    this.bytes += chunk.length;
    if (this.bytes > this.max) {
      cb(Errors.tooLarge());
      return;
    }
    cb(null, chunk);
  }
}

/** Passes data through while hashing and counting it. */
class HashTap extends Transform {
  readonly hash = createHash('sha256');
  bytes = 0;
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback): void {
    this.hash.update(chunk);
    this.bytes += chunk.length;
    cb(null, chunk);
  }
}

async function fsyncFile(file: string): Promise<void> {
  const fh = await open(file, 'r+');
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

const tmpSuffix = (): string => `.${randomBytes(8).toString('hex')}.tmp`;

/**
 * Read and discard the rest of a request body (at most `max` bytes), so an early
 * response doesn't make Node reset the connection while the client is still sending.
 * Bodies larger than `max` are cut off; the connection is then closed by Node.
 */
export async function discardBody(body: Readable, max = CHUNK_SIZE): Promise<void> {
  if (body.readableEnded || body.destroyed) return;
  let seen = 0;
  await new Promise<void>((resolve) => {
    const done = (): void => {
      body.off('data', onData);
      body.off('end', done);
      body.off('error', done);
      body.off('close', done);
      resolve();
    };
    const onData = (c: Buffer): void => {
      seen += c.length;
      if (seen > max) {
        body.pause();
        done();
      }
    };
    body.on('data', onData);
    body.once('end', done);
    body.once('error', done);
    body.once('close', done);
    body.resume();
  });
}

export class UploadService {
  /** Recordings currently being completed (single api process, see PLAN). */
  readonly #completing = new Set<string>();

  constructor(private readonly deps: UploadDeps) {}

  // ---------- access ----------

  /**
   * Load a recording and apply RBAC. Unknown and unauthorized ids both give 404,
   * so ids can't be probed.
   */
  async #loadVisible(id: string, auth: AuthContext): Promise<RecordingWithOwner> {
    const rec = await this.deps.db.recording.findUnique({
      where: { id },
      include: { agent: { select: { supervisorId: true } } },
    });
    if (
      !rec ||
      !canAccessRecording(auth, { agentId: rec.agentId, ownerSupervisorId: rec.agent.supervisorId })
    ) {
      throw Errors.notFound();
    }
    return rec;
  }

  /** Uploads are mutated only by the owning agent, from the device that started them. */
  async #loadOwned(id: string, auth: AuthContext): Promise<RecordingWithOwner> {
    const rec = await this.#loadVisible(id, auth);
    if (rec.agentId !== auth.agentId || rec.deviceId !== auth.deviceRowId) {
      throw Errors.forbidden();
    }
    return rec;
  }

  async #assertDiskSpace(neededBytes: number): Promise<void> {
    const u = await this.deps.diskUsage(this.deps.dataDir);
    if (u.freePercent < this.deps.minFreeDiskPercent || u.freeBytes < neededBytes * 2) {
      throw Errors.insufficientStorage();
    }
  }

  async #receivedChunks(id: string): Promise<number[]> {
    let names: string[];
    try {
      names = await readdir(chunkDir(this.deps.dataDir, id));
    } catch {
      return [];
    }
    return names
      .map(chunkIndexFromName)
      .filter((i): i is number => i !== null)
      .sort((a, b) => a - b);
  }

  async #state(rec: Recording): Promise<UploadState> {
    const all = Array.from({ length: rec.totalChunks }, (_, i) => i);
    const received =
      rec.status === 'INIT'
        ? (await this.#receivedChunks(rec.id)).filter((i) => i < rec.totalChunks)
        : all;
    const have = new Set(received);
    return {
      recordingId: rec.id,
      status: rec.status,
      chunkSize: CHUNK_SIZE,
      totalChunks: rec.totalChunks,
      receivedChunks: received,
      missingChunks: all.filter((i) => !have.has(i)),
    };
  }

  // ---------- init ----------

  /** Returns [created, state]. Same id + same params is idempotent; anything else is 409. */
  async init(input: InitInput, auth: AuthContext): Promise<[boolean, UploadState]> {
    if (input.totalChunks !== Math.ceil(input.fileSize / CHUNK_SIZE)) {
      throw Errors.badRequest('totalChunks does not match fileSize');
    }
    const existing = await this.deps.db.recording.findUnique({ where: { id: input.recordingId } });
    if (existing) return [false, await this.#resumeInit(existing, input, auth)];

    await this.#assertDiskSpace(input.fileSize);
    try {
      const rec = await this.deps.db.recording.create({
        data: {
          id: input.recordingId,
          agentId: auth.agentId,
          deviceId: auth.deviceRowId,
          mimeType: input.mimeType,
          fileSize: input.fileSize,
          totalChunks: input.totalChunks,
          sha256: input.sha256,
          phoneNumber: input.phoneNumber ?? null,
          direction: input.direction ?? null,
          startTime: input.startTime ?? null,
          durationSec: input.durationSec ?? null,
          contactName: input.contactName ?? null,
          consentNotified: input.consentNotified ?? null,
        },
      });
      return [true, await this.#state(rec)];
    } catch (err) {
      // Concurrent init with the same id: fall back to the idempotent comparison.
      if ((err as { code?: string }).code === 'P2002') {
        const again = await this.deps.db.recording.findUnique({ where: { id: input.recordingId } });
        if (again) return [false, await this.#resumeInit(again, input, auth)];
      }
      throw err;
    }
  }

  async #resumeInit(rec: Recording, input: InitInput, auth: AuthContext): Promise<UploadState> {
    const same =
      rec.agentId === auth.agentId &&
      rec.deviceId === auth.deviceRowId &&
      rec.mimeType === input.mimeType &&
      rec.fileSize === input.fileSize &&
      rec.totalChunks === input.totalChunks &&
      rec.sha256 === input.sha256 &&
      rec.phoneNumber === (input.phoneNumber ?? null) &&
      rec.direction === (input.direction ?? null) &&
      (rec.startTime?.getTime() ?? null) === (input.startTime?.getTime() ?? null) &&
      rec.durationSec === (input.durationSec ?? null) &&
      rec.contactName === (input.contactName ?? null) &&
      rec.consentNotified === (input.consentNotified ?? null);
    // Same response whether the id belongs to someone else or params differ.
    if (!same) throw Errors.conflict('Recording id already used with different parameters');
    return this.#state(rec);
  }

  // ---------- chunks ----------

  async putChunk(
    id: string,
    index: number,
    body: Readable,
    meta: { sha256: string; contentLength: number | null },
    auth: AuthContext,
  ): Promise<{ index: number; stored: boolean }> {
    const rec = await this.#loadOwned(id, auth);
    if (rec.status !== 'INIT' || this.#completing.has(id)) {
      throw Errors.conflict('Upload is already complete');
    }
    if (index >= rec.totalChunks) throw Errors.badRequest('Chunk index out of range');
    const expected = expectedChunkSize(rec.fileSize, rec.totalChunks, index);
    if (meta.contentLength !== null && meta.contentLength !== expected) {
      throw Errors.badRequest('Chunk size mismatch');
    }

    const final = chunkPath(this.deps.dataDir, id, index);
    if (await exists(final)) {
      await discardBody(body); // already stored, and verified when it was stored
      return { index, stored: false };
    }
    await this.#assertDiskSpace(expected);
    await mkdir(path.dirname(final), { recursive: true, mode: 0o700 });

    const tmp = final + tmpSuffix();
    const limit = new ByteLimit(expected);
    const tap = new HashTap();
    try {
      await pipeline(body, limit, tap, createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
      if (tap.bytes !== expected) throw Errors.badRequest('Chunk size mismatch');
      if (tap.hash.digest('hex') !== meta.sha256) throw Errors.unprocessable('Chunk hash mismatch');
      if (await exists(final)) {
        // A concurrent upload of the same (verified) chunk won the race.
        await unlink(tmp);
        return { index, stored: false };
      }
      await rename(tmp, final);
      return { index, stored: true };
    } catch (err) {
      await rm(tmp, { force: true });
      if (err instanceof AppError) throw err;
      if (limit.bytes > expected) throw Errors.badRequest('Chunk size mismatch');
      throw err;
    }
  }

  async chunks(id: string, auth: AuthContext): Promise<UploadState> {
    return this.#state(await this.#loadVisible(id, auth));
  }

  async status(id: string, auth: AuthContext) {
    const rec = await this.#loadVisible(id, auth);
    const s = await this.#state(rec);
    return {
      recordingId: rec.id,
      status: rec.status,
      fileSize: rec.fileSize,
      totalChunks: rec.totalChunks,
      receivedCount: s.receivedChunks.length,
      createdAt: rec.createdAt.toISOString(),
      uploadedAt: rec.uploadedAt?.toISOString() ?? null,
    };
  }

  // ---------- abort ----------

  async abort(id: string, auth: AuthContext, ctx: AuditContext): Promise<void> {
    const rec = await this.#loadOwned(id, auth);
    if (rec.status !== 'INIT' || this.#completing.has(id)) {
      throw Errors.conflict('Upload is already complete');
    }
    const { count } = await this.deps.db.recording.deleteMany({ where: { id, status: 'INIT' } });
    if (count !== 1) throw Errors.conflict('Upload is already complete');
    await rm(chunkDir(this.deps.dataDir, id), { recursive: true, force: true });
    await writeAudit(this.deps.db, {
      ...ctx,
      actorId: auth.agentId,
      action: 'RECORDING_ABORTED',
      resourceId: id,
    });
  }

  // ---------- complete ----------

  async complete(
    id: string,
    auth: AuthContext,
    ctx: AuditContext,
  ): Promise<{ recordingId: string; status: RecordingStatus }> {
    const rec = await this.#loadOwned(id, auth);
    if (rec.status !== 'INIT') return { recordingId: id, status: rec.status }; // idempotent retry
    if (this.#completing.has(id)) throw Errors.conflict('Upload completion already in progress');
    this.#completing.add(id);
    try {
      return await this.#complete(rec, auth, ctx);
    } finally {
      this.#completing.delete(id);
    }
  }

  async #complete(
    rec: Recording,
    auth: AuthContext,
    ctx: AuditContext,
  ): Promise<{ recordingId: string; status: RecordingStatus }> {
    const { db, dataDir, keyring, queue } = this.deps;
    const state = await this.#state(rec);
    if (state.missingChunks.length > 0) throw Errors.chunksMissing(state.missingChunks);
    await this.#assertDiskSpace(rec.fileSize);

    const relPath = recordingRelPath(rec.agentId, rec.createdAt, rec.id);
    const finalPath = resolveRecordingPath(dataDir, relPath);
    const tmpPath = finalPath + tmpSuffix();
    await mkdir(path.dirname(finalPath), { recursive: true, mode: 0o700 });

    const master = keyring.current();
    const dataKey = generateDataKey();
    const noncePrefix = randomBytes(NONCE_PREFIX_BYTES);
    const tap = new HashTap();
    const enc = new EncryptStream({
      dataKey,
      recordingId: rec.id,
      keyId: master.id,
      noncePrefix,
    });
    const dir = chunkDir(dataDir, rec.id);
    const total = rec.totalChunks;
    async function* chunks(): AsyncGenerator<Buffer> {
      for (let i = 0; i < total; i++) {
        for await (const b of createReadStream(chunkPath(dataDir, rec.id, i))) yield b as Buffer;
      }
    }

    let renamed = false;
    try {
      await pipeline(
        Readable.from(chunks()),
        tap,
        enc,
        createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 }),
      );
      if (tap.bytes !== rec.fileSize || tap.hash.digest('hex') !== rec.sha256) {
        throw Errors.unprocessable('File hash mismatch');
      }
      await fsyncFile(tmpPath);
      await rename(tmpPath, finalPath);
      renamed = true;

      const wrapped = wrapDataKey(dataKey, master.key, master.id, rec.id);
      const now = new Date();
      await db.$transaction(async (tx) => {
        const { count } = await tx.recording.updateMany({
          where: { id: rec.id, status: 'INIT' },
          data: {
            status: 'UPLOADED',
            filePath: relPath,
            keyId: master.id,
            wrappedDataKey: new Uint8Array(wrapped),
            iv: new Uint8Array(noncePrefix),
            authTag: new Uint8Array(enc.finalTag),
            uploadedAt: now,
            deleteAfter: new Date(now.getTime() + this.deps.retentionDays * 86_400_000),
          },
        });
        if (count !== 1) throw Errors.conflict('Upload is already complete');
        await queue.enqueueWh24Send(tx, rec.id);
        await writeAudit(tx, {
          ...ctx,
          actorId: auth.agentId,
          action: 'RECORDING_UPLOADED',
          resourceId: rec.id,
          metadata: { fileSize: rec.fileSize, keyId: master.id },
        });
      });
    } catch (err) {
      await rm(tmpPath, { force: true });
      if (renamed) await rm(finalPath, { force: true });
      throw err;
    } finally {
      dataKey.fill(0);
    }

    // Best effort: the commit has happened; leftovers are removed by the tmp cleanup job.
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    return { recordingId: rec.id, status: 'UPLOADED' };
  }
}
