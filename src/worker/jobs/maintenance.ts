/**
 * Scheduled maintenance run by the worker:
 *  - tmpCleanup  (every 30 min): upload chunk folders untouched for TMP_CHUNK_MAX_AGE_HOURS
 *  - retention   (daily):        recordings past deleteAfter -> delete file + row, keep a
 *                                tombstone (for the 410 page), audit; abandoned INIT uploads
 *  - diskCheck   (every 15 min): alert when the data volume is more than 80 % used
 */
import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { writeAudit } from '../../shared/audit.js';
import { isUuid } from '../../shared/crypto/ids.js';
import type { Db } from '../../shared/db.js';
import type { Logger } from '../../shared/logger.js';
import type { DiskUsage } from '../../shared/storage/disk.js';
import { chunkDir, chunkRoot, resolveRecordingPath } from '../../shared/storage/paths.js';
import type { AlertSender } from '../../shared/wh24/alerts.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Newest mtime of a directory and the files directly inside it. */
async function lastActivity(dir: string): Promise<number> {
  let newest = (await stat(dir)).mtimeMs;
  for (const name of await readdir(dir)) {
    try {
      newest = Math.max(newest, (await stat(path.join(dir, name))).mtimeMs);
    } catch {
      // vanished meanwhile
    }
  }
  return newest;
}

export async function tmpCleanup(o: {
  dataDir: string;
  maxAgeHours: number;
  logger: Logger;
  now?: () => number;
}): Promise<number> {
  const now = (o.now ?? Date.now)();
  let names: string[];
  try {
    names = await readdir(chunkRoot(o.dataDir));
  } catch {
    return 0; // nothing uploaded yet
  }
  let removed = 0;
  for (const name of names) {
    if (!isUuid(name)) continue; // only ever touch folders this app created
    const dir = chunkDir(o.dataDir, name);
    try {
      if (now - (await lastActivity(dir)) > o.maxAgeHours * HOUR) {
        await rm(dir, { recursive: true, force: true });
        removed++;
      }
    } catch (err) {
      o.logger.warn({ recordingId: name, err }, 'tmp cleanup failed for folder');
    }
  }
  if (removed) o.logger.info({ removed }, 'stale upload chunks removed');
  return removed;
}

export interface RetentionResult {
  deleted: number;
  abandoned: number;
}

/**
 * Delete expired recordings in batches. The file goes first: if the DB step then fails,
 * the next run retries the row (a missing file is tolerated).
 */
export async function retention(o: {
  db: Db;
  dataDir: string;
  logger: Logger;
  /** INIT uploads older than this many days are dropped (with their chunks). */
  abandonedInitDays?: number;
  batchSize?: number;
  now?: () => Date;
}): Promise<RetentionResult> {
  const now = (o.now ?? (() => new Date()))();
  const batch = o.batchSize ?? 100;
  let deleted = 0;

  for (;;) {
    const due = await o.db.recording.findMany({
      where: { deleteAfter: { lt: now }, status: { not: 'INIT' } },
      select: { id: true, agentId: true, filePath: true },
      orderBy: { deleteAfter: 'asc' },
      take: batch,
    });
    if (due.length === 0) break;
    for (const rec of due) {
      try {
        if (rec.filePath) await rm(resolveRecordingPath(o.dataDir, rec.filePath), { force: true });
        await o.db.$transaction(async (tx) => {
          await tx.deletedRecording.upsert({
            where: { id: rec.id },
            create: { id: rec.id, agentId: rec.agentId, deletedAt: now },
            update: {},
          });
          await tx.recording.delete({ where: { id: rec.id } });
          await writeAudit(tx, { action: 'RECORDING_DELETED_RETENTION', resourceId: rec.id });
        });
        deleted++;
      } catch (err) {
        o.logger.error({ recordingId: rec.id, err }, 'retention delete failed');
      }
    }
    if (due.length < batch) break;
  }

  const cutoff = new Date(now.getTime() - (o.abandonedInitDays ?? 7) * DAY);
  const stale = await o.db.recording.findMany({
    where: { status: 'INIT', createdAt: { lt: cutoff } },
    select: { id: true },
    take: 1000,
  });
  let abandoned = 0;
  for (const { id } of stale) {
    const { count } = await o.db.recording.deleteMany({ where: { id, status: 'INIT' } });
    if (count) {
      abandoned++;
      await rm(chunkDir(o.dataDir, id), { recursive: true, force: true });
      await writeAudit(o.db, {
        action: 'RECORDING_ABORTED',
        resourceId: id,
        metadata: { reason: 'abandoned_upload' },
      });
    }
  }
  if (deleted || abandoned) o.logger.info({ deleted, abandoned }, 'retention run finished');
  return { deleted, abandoned };
}

export const DISK_ALERT_USED_PERCENT = 80;

/** Alerts when usage is above 80 %, at most once per `repeatHours` while it stays high. */
export class DiskCheck {
  #lastAlert: number | null = null;

  constructor(
    private readonly o: {
      dataDir: string;
      usage: (dir: string) => Promise<DiskUsage>;
      alerter: AlertSender;
      logger: Logger;
      repeatHours?: number;
      now?: () => number;
    },
  ) {}

  async run(): Promise<boolean> {
    const u = await this.o.usage(this.o.dataDir);
    const now = (this.o.now ?? Date.now)();
    if (u.usedPercent <= DISK_ALERT_USED_PERCENT) {
      this.#lastAlert = null;
      return false;
    }
    if (this.#lastAlert !== null && now - this.#lastAlert < (this.o.repeatHours ?? 6) * HOUR) {
      return false;
    }
    this.#lastAlert = now;
    const msg =
      `Data volume is ${u.usedPercent.toFixed(1)}% full (${(u.freeBytes / 1024 ** 3).toFixed(1)} GiB free). ` +
      'New uploads are refused once free space falls below MIN_FREE_DISK_PERCENT. ' +
      'Check retention and consider growing the EBS volume.';
    this.o.logger.warn({ usedPercent: u.usedPercent }, 'disk usage high');
    await this.o.alerter.send('DISK_HIGH', msg);
    return true;
  }
}
