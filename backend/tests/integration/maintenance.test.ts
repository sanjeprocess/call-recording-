import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import type { Db } from '../../src/shared/db.js';
import { resolveRecordingPath } from '../../src/shared/storage/paths.js';
import type { AlertKind } from '../../src/shared/wh24/alerts.js';
import { DiskCheck, retention, tmpCleanup } from '../../src/worker/jobs/maintenance.js';
import { silentLogger } from '../helpers/testEnv.js';
import { buildApp, session, testDb } from './fixtures.js';
import { uploadRecording } from './flows.js';

let db: Db;
let app: Express;
let dataDir: string;
const logger = silentLogger();

beforeAll(async () => {
  db = testDb();
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'callsync-maint-'));
  app = buildApp(db, { config: { DATA_DIR: dataDir } }).app;
});
afterAll(async () => {
  await db.$disconnect();
  await rm(dataDir, { recursive: true, force: true });
});

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

describe('tmp chunk cleanup', () => {
  it('removes only UUID chunk folders idle for longer than the window', async () => {
    const tmp = path.join(dataDir, 'tmp');
    const old = randomUUID();
    const fresh = randomUUID();
    for (const d of [old, fresh, 'not-a-uuid']) {
      await mkdir(path.join(tmp, d), { recursive: true });
      await writeFile(path.join(tmp, d, '0.part'), 'x');
    }
    const sevenHoursAgo = new Date(Date.now() - 7 * 3_600_000);
    for (const d of [old, 'not-a-uuid']) {
      await utimes(path.join(tmp, d, '0.part'), sevenHoursAgo, sevenHoursAgo);
      await utimes(path.join(tmp, d), sevenHoursAgo, sevenHoursAgo);
    }
    expect(await tmpCleanup({ dataDir, maxAgeHours: 6, logger })).toBe(1);
    expect(await exists(path.join(tmp, old))).toBe(false);
    expect(await exists(path.join(tmp, fresh))).toBe(true);
    expect(await exists(path.join(tmp, 'not-a-uuid'))).toBe(true);
  });
});

describe('retention', () => {
  it('deletes expired recordings (file + row), keeps a tombstone and audits', async () => {
    const expired = await uploadRecording(app, db);
    const kept = await uploadRecording(app, db);
    await db.recording.update({
      where: { id: expired.id },
      data: { deleteAfter: new Date(Date.now() - 1000) },
    });
    const rel = (await db.recording.findUniqueOrThrow({ where: { id: expired.id } })).filePath!;
    const file = resolveRecordingPath(dataDir, rel);
    expect(await exists(file)).toBe(true);

    const r = await retention({ db, dataDir, logger });
    expect(r.deleted).toBeGreaterThanOrEqual(1);
    expect(await exists(file)).toBe(false);
    expect(await db.recording.findUnique({ where: { id: expired.id } })).toBeNull();
    expect(await db.deletedRecording.findUnique({ where: { id: expired.id } })).toMatchObject({
      agentId: expired.agent.id,
    });
    expect(
      await db.auditLog.count({
        where: { resourceId: expired.id, action: 'RECORDING_DELETED_RETENTION' },
      }),
    ).toBe(1);
    expect(await db.recording.findUnique({ where: { id: kept.id } })).not.toBeNull();
    // Idempotent.
    await retention({ db, dataDir, logger });
    expect(await db.deletedRecording.count({ where: { id: expired.id } })).toBe(1);
  });

  it('drops uploads abandoned in INIT for more than 7 days', async () => {
    const s = await session(app, db);
    const id = randomUUID();
    await db.recording.create({
      data: {
        id,
        agentId: s.agent.id,
        deviceId: s.device.id,
        mimeType: 'audio/mp4',
        fileSize: 10,
        totalChunks: 1,
        sha256: 'a'.repeat(64),
        createdAt: new Date(Date.now() - 8 * 86_400_000),
      },
    });
    await mkdir(path.join(dataDir, 'tmp', id), { recursive: true });
    const r = await retention({ db, dataDir, logger });
    expect(r.abandoned).toBeGreaterThanOrEqual(1);
    expect(await db.recording.findUnique({ where: { id } })).toBeNull();
    expect(await exists(path.join(dataDir, 'tmp', id))).toBe(false);
  });
});

describe('disk check', () => {
  it('alerts above 80 % used, then throttles, and re-arms after recovery', async () => {
    const sent: AlertKind[] = [];
    let used = 85;
    let now = 0;
    const check = new DiskCheck({
      dataDir,
      usage: () =>
        Promise.resolve({
          totalBytes: 100e9,
          freeBytes: (100 - used) * 1e9,
          freePercent: 100 - used,
          usedPercent: used,
        }),
      alerter: {
        send: (kind) => {
          sent.push(kind);
          return Promise.resolve(true);
        },
      },
      logger,
      now: () => now,
    });
    expect(await check.run()).toBe(true);
    now += 3_600_000;
    expect(await check.run()).toBe(false); // throttled (6 h)
    used = 70;
    expect(await check.run()).toBe(false);
    used = 90;
    expect(await check.run()).toBe(true); // re-armed after recovery
    expect(sent).toEqual(['DISK_HIGH', 'DISK_HIGH']);
  });
});
