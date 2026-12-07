import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import request from 'supertest';
import { unwrapDataKey } from '../../src/shared/crypto/envelope.js';
import type { Keyring } from '../../src/shared/crypto/keyring.js';
import { EncryptedFile } from '../../src/shared/crypto/segmentedGcm.js';
import { CHUNK_SIZE } from '../../src/shared/constants.js';
import type { Db } from '../../src/shared/db.js';
import type { DiskUsage } from '../../src/shared/storage/disk.js';
import { resolveRecordingPath } from '../../src/shared/storage/paths.js';
import { hashToken, newRefreshToken } from '../../src/shared/auth/refreshTokens.js';
import { FakeQueue } from '../helpers/fakeQueue.js';
import { testTokens } from '../helpers/keys.js';
import { buildApp, createAgent, session, testDb } from './fixtures.js';

let db: Db;
let app: Express;
let dataDir: string;
let keyring: Keyring;
const queue = new FakeQueue();
const disk: { usage: DiskUsage } = {
  usage: { totalBytes: 100e9, freeBytes: 50e9, freePercent: 50, usedPercent: 50 },
};

beforeAll(async () => {
  db = testDb();
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'callsync-upload-'));
  const built = buildApp(db, {
    config: { DATA_DIR: dataDir },
    queue,
    diskUsage: () => Promise.resolve(disk.usage),
  });
  app = built.app;
  keyring = built.keyring;
});
afterAll(async () => {
  await db.$disconnect();
  await rm(dataDir, { recursive: true, force: true });
});

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

interface Upload {
  id: string;
  file: Buffer;
  chunks: Buffer[];
  body: Record<string, unknown>;
}

function makeUpload(size: number, extra: Record<string, unknown> = {}): Upload {
  const file = randomBytes(size);
  const chunks: Buffer[] = [];
  for (let o = 0; o < size; o += CHUNK_SIZE) chunks.push(file.subarray(o, o + CHUNK_SIZE));
  const id = randomUUID();
  return {
    id,
    file,
    chunks,
    body: {
      recordingId: id,
      mimeType: 'audio/mp4',
      fileSize: size,
      totalChunks: chunks.length,
      sha256: sha(file),
      phoneNumber: '+94771234551',
      direction: 'OUTGOING',
      startTime: '2026-12-07T09:30:00.000Z',
      durationSec: 61,
      contactName: 'Customer A',
      consentNotified: true,
      ...extra,
    },
  };
}

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const init = (t: string, body: object) =>
  request(app).post('/recordings/init').set(auth(t)).send(body);
const putChunk = (t: string, id: string, i: number, data: Buffer, hash = sha(data)) =>
  request(app)
    .put(`/recordings/${id}/chunks/${i}`)
    .set(auth(t))
    .set('Content-Type', 'application/octet-stream')
    .set('X-Chunk-SHA256', hash)
    .send(data);
const complete = (t: string, id: string) =>
  request(app).post(`/recordings/${id}/complete`).set(auth(t)).send({});
const chunksOf = (t: string, id: string) =>
  request(app).get(`/recordings/${id}/chunks`).set(auth(t));
const statusOf = (t: string, id: string) =>
  request(app).get(`/recordings/${id}/status`).set(auth(t));

async function uploadAll(t: string, u: Upload): Promise<void> {
  expect((await init(t, u.body)).status).toBe(201);
  for (const [i, c] of u.chunks.entries()) expect((await putChunk(t, u.id, i, c)).status).toBe(201);
}

async function decryptStored(id: string): Promise<Buffer> {
  const rec = await db.recording.findUniqueOrThrow({ where: { id } });
  const dataKey = unwrapDataKey(rec.wrappedDataKey!, keyring.get(rec.keyId!), rec.keyId!, id);
  const f = await EncryptedFile.open(resolveRecordingPath(dataDir, rec.filePath!), {
    dataKey,
    recordingId: id,
    expectedSize: rec.fileSize,
  });
  const out: Buffer[] = [];
  for await (const c of f.createReadStream()) out.push(c as Buffer);
  await f.close();
  return Buffer.concat(out);
}

const tmpDirExists = async (id: string) =>
  stat(path.join(dataDir, 'tmp', id)).then(
    () => true,
    () => false,
  );

describe('upload: happy path and resume', () => {
  it('uploads a multi-chunk file, resumes after a gap, encrypts and enqueues', async () => {
    const s = await session(app, db);
    const u = makeUpload(2 * CHUNK_SIZE + 12_345);
    const r0 = await init(s.accessToken, u.body);
    expect(r0.status).toBe(201);
    expect(r0.body).toMatchObject({ status: 'INIT', chunkSize: CHUNK_SIZE, totalChunks: 3 });

    expect((await putChunk(s.accessToken, u.id, 0, u.chunks[0]!)).status).toBe(201);
    expect((await putChunk(s.accessToken, u.id, 2, u.chunks[2]!)).status).toBe(201);

    // "App restarts": init again with the same params resumes.
    const again = await init(s.accessToken, u.body);
    expect(again.status).toBe(200);
    expect(again.body.receivedChunks).toEqual([0, 2]);
    expect((await chunksOf(s.accessToken, u.id)).body.missingChunks).toEqual([1]);

    const early = await complete(s.accessToken, u.id);
    expect(early.status).toBe(409);
    expect(early.body.error).toMatchObject({ code: 'CHUNKS_MISSING', missing: [1] });

    expect((await putChunk(s.accessToken, u.id, 1, u.chunks[1]!)).status).toBe(201);
    // Re-sending a stored chunk is a no-op.
    const dup = await putChunk(s.accessToken, u.id, 1, u.chunks[1]!);
    expect(dup.status).toBe(200);
    expect(dup.body).toEqual({ index: 1, stored: false });

    const done = await complete(s.accessToken, u.id);
    expect(done.status).toBe(200);
    expect(done.body).toEqual({ recordingId: u.id, status: 'UPLOADED' });

    const rec = await db.recording.findUniqueOrThrow({ where: { id: u.id } });
    expect(rec.status).toBe('UPLOADED');
    expect(rec.keyId).toBe(keyring.current().id);
    expect(rec.wrappedDataKey).toHaveLength(61);
    expect(rec.iv).toHaveLength(8);
    expect(rec.authTag).toHaveLength(16);
    expect(rec.deleteAfter!.getTime()).toBeGreaterThan(Date.now() + 89 * 86_400_000);
    expect((await decryptStored(u.id)).equals(u.file)).toBe(true);

    expect(await tmpDirExists(u.id)).toBe(false);
    expect(queue.sent).toContain(u.id);
    expect(
      await db.auditLog.count({ where: { resourceId: u.id, action: 'RECORDING_UPLOADED' } }),
    ).toBe(1);

    // Idempotent complete; further chunks are refused.
    expect((await complete(s.accessToken, u.id)).body.status).toBe('UPLOADED');
    expect((await putChunk(s.accessToken, u.id, 0, u.chunks[0]!)).status).toBe(409);
    const st = await statusOf(s.accessToken, u.id);
    expect(st.status).toBe(200);
    expect(st.body).toMatchObject({ status: 'UPLOADED', receivedCount: 3 });
    expect(st.body.phoneNumber).toBeUndefined();
  });

  it('accepts uppercase recording ids and stores them lowercase', async () => {
    const s = await session(app, db);
    const u = makeUpload(500);
    const upper = u.id.toUpperCase();
    expect((await init(s.accessToken, { ...u.body, recordingId: upper })).status).toBe(201);
    expect((await putChunk(s.accessToken, upper, 0, u.file)).status).toBe(201);
    expect((await complete(s.accessToken, upper)).status).toBe(200);
    expect((await db.recording.findUniqueOrThrow({ where: { id: u.id } })).status).toBe('UPLOADED');
  });
});

describe('upload: validation', () => {
  it('init rejects bad mime, oversize, wrong chunk count and unknown fields', async () => {
    const s = await session(app, db);
    const u = makeUpload(1000);
    const cases: [Record<string, unknown>, number][] = [
      [{ mimeType: 'application/x-sh' }, 400],
      [{ mimeType: 'audio/wav' }, 400],
      [{ fileSize: 200 * 1024 * 1024 + 1, totalChunks: 41 }, 400],
      [{ totalChunks: 2 }, 400],
      [{ fileSize: 0 }, 400],
      [{ sha256: 'abc' }, 400],
      [{ phoneNumber: '077-123; DROP' }, 400],
      [{ contactName: 'a\u0000b' }, 400],
      [{ isAdmin: true }, 400],
    ];
    for (const [patch, code] of cases) {
      const res = await init(s.accessToken, { ...u.body, ...patch });
      expect([JSON.stringify(patch), res.status]).toEqual([JSON.stringify(patch), code]);
    }
  });

  it('init with the same id but different params is a conflict', async () => {
    const s = await session(app, db);
    const u = makeUpload(1000);
    expect((await init(s.accessToken, u.body)).status).toBe(201);
    const res = await init(s.accessToken, { ...u.body, durationSec: 62 });
    expect(res.status).toBe(409);
  });

  it('chunk PUT checks hash, size, index, content type and header', async () => {
    const s = await session(app, db);
    const u = makeUpload(CHUNK_SIZE + 100);
    expect((await init(s.accessToken, u.body)).status).toBe(201);
    const c0 = u.chunks[0]!;

    const badHash = await putChunk(s.accessToken, u.id, 0, c0, sha(Buffer.from('other')));
    expect(badHash.status).toBe(422);
    expect(badHash.body.error.code).toBe('UNPROCESSABLE');

    expect((await putChunk(s.accessToken, u.id, 0, c0.subarray(0, 1000))).status).toBe(400);
    expect((await putChunk(s.accessToken, u.id, 1, u.chunks[1]!.subarray(1))).status).toBe(400);
    expect((await putChunk(s.accessToken, u.id, 2, u.chunks[1]!)).status).toBe(400);

    const noHeader = await request(app)
      .put(`/recordings/${u.id}/chunks/0`)
      .set(auth(s.accessToken))
      .set('Content-Type', 'application/octet-stream')
      .send(c0);
    expect(noHeader.status).toBe(400);
    const wrongType = await request(app)
      .put(`/recordings/${u.id}/chunks/1`)
      .set(auth(s.accessToken))
      .set('Content-Type', 'text/plain')
      .set('X-Chunk-SHA256', sha(u.chunks[1]!))
      .send(u.chunks[1]!.toString('latin1'));
    expect(wrongType.status).toBe(415);

    // Nothing was stored by any of the rejected requests, and no temp files linger.
    expect((await chunksOf(s.accessToken, u.id)).body.receivedChunks).toEqual([]);
    const left = await readdir(path.join(dataDir, 'tmp', u.id)).catch(() => []);
    expect(left).toEqual([]);
  });

  it('complete rejects a full-file hash mismatch with 422 and leaves no file', async () => {
    const s = await session(app, db);
    const u = makeUpload(2000);
    // Declare a different whole-file hash than the chunk actually hashes to.
    u.body.sha256 = sha(Buffer.from('not the file'));
    await uploadAll(s.accessToken, u);
    const res = await complete(s.accessToken, u.id);
    expect(res.status).toBe(422);
    const rec = await db.recording.findUniqueOrThrow({ where: { id: u.id } });
    expect(rec.status).toBe('INIT');
    expect(rec.filePath).toBeNull();
    const agentDir = path.join(dataDir, rec.agentId);
    const encFiles: string[] = await readdir(agentDir, { recursive: true }).catch(() => []);
    expect(encFiles.filter((f) => f.endsWith('.enc') || f.endsWith('.tmp'))).toEqual([]);
  });

  it('rolls back when enqueueing fails: still INIT, no encrypted file, chunks kept', async () => {
    const s = await session(app, db);
    const u = makeUpload(3000);
    await uploadAll(s.accessToken, u);
    queue.fail = true;
    try {
      expect((await complete(s.accessToken, u.id)).status).toBe(500);
    } finally {
      queue.fail = false;
    }
    const rec = await db.recording.findUniqueOrThrow({ where: { id: u.id } });
    expect(rec.status).toBe('INIT');
    expect(await tmpDirExists(u.id)).toBe(true);
    expect((await complete(s.accessToken, u.id)).status).toBe(200);
    expect((await decryptStored(u.id)).equals(u.file)).toBe(true);
  });

  it.each([
    ['..%2f..%2fetc', 'status'],
    ['%2e%2e', 'status'],
    ['not-a-uuid', 'chunks'],
    ['12345678-1234-1234-1234-1234567890ab%00', 'status'],
  ])('rejects id %p with 400', async (id, what) => {
    const s = await session(app, db);
    const res = await request(app).get(`/recordings/${id}/${what}`).set(auth(s.accessToken));
    expect(res.status).toBe(400);
  });

  it.each(['01', '-1', '1e1', '40', '999', '%2e%2e'])(
    'rejects chunk index %p with 400',
    async (idx) => {
      const s = await session(app, db);
      const res = await request(app)
        .put(`/recordings/${randomUUID()}/chunks/${idx}`)
        .set(auth(s.accessToken))
        .set('Content-Type', 'application/octet-stream')
        .set('X-Chunk-SHA256', sha(Buffer.from('x')))
        .send(Buffer.from('x'));
      expect(res.status).toBe(400);
    },
  );

  it('returns 507 when the disk is low', async () => {
    const s = await session(app, db);
    const u = makeUpload(1000);
    disk.usage = { totalBytes: 100e9, freeBytes: 5e9, freePercent: 5, usedPercent: 95 };
    try {
      const res = await init(s.accessToken, u.body);
      expect(res.status).toBe(507);
      expect(res.body.error.code).toBe('INSUFFICIENT_STORAGE');
    } finally {
      disk.usage = { totalBytes: 100e9, freeBytes: 50e9, freePercent: 50, usedPercent: 50 };
    }
    expect((await init(s.accessToken, u.body)).status).toBe(201);
    disk.usage = { totalBytes: 100e9, freeBytes: 5e9, freePercent: 5, usedPercent: 95 };
    try {
      expect((await putChunk(s.accessToken, u.id, 0, u.file)).status).toBe(507);
    } finally {
      disk.usage = { totalBytes: 100e9, freeBytes: 50e9, freePercent: 50, usedPercent: 50 };
    }
  });

  it('requires authentication', async () => {
    expect((await request(app).post('/recordings/init').send({})).status).toBe(401);
    expect((await request(app).get(`/recordings/${randomUUID()}/status`)).status).toBe(401);
  });
});

describe('upload: abort', () => {
  it('deletes the row and chunks, audits, and the id is then unknown', async () => {
    const s = await session(app, db);
    const u = makeUpload(1000);
    await uploadAll(s.accessToken, u);
    const res = await request(app)
      .post(`/recordings/${u.id}/abort`)
      .set(auth(s.accessToken))
      .send({});
    expect(res.status).toBe(204);
    expect(await db.recording.findUnique({ where: { id: u.id } })).toBeNull();
    expect(await tmpDirExists(u.id)).toBe(false);
    expect(
      await db.auditLog.count({ where: { resourceId: u.id, action: 'RECORDING_ABORTED' } }),
    ).toBe(1);
    expect((await complete(s.accessToken, u.id)).status).toBe(404);
  });
});

describe('upload: IDOR and RBAC', () => {
  it("agent B cannot reach agent A's recording through any upload route", async () => {
    const a = await session(app, db);
    const b = await session(app, db);
    const u = makeUpload(1000);
    await uploadAll(a.accessToken, u);

    const probes = [
      await statusOf(b.accessToken, u.id),
      await chunksOf(b.accessToken, u.id),
      await complete(b.accessToken, u.id),
      await putChunk(b.accessToken, u.id, 0, u.file),
      await request(app).post(`/recordings/${u.id}/abort`).set(auth(b.accessToken)).send({}),
    ];
    const unknown = await statusOf(b.accessToken, randomUUID());
    for (const p of probes) {
      expect(p.status).toBe(404);
      expect(p.body.error).toEqual(unknown.body.error); // indistinguishable from unknown ids
    }
    // B cannot hijack the id with init either.
    expect((await init(b.accessToken, u.body)).status).toBe(409);
    expect((await db.recording.findUniqueOrThrow({ where: { id: u.id } })).status).toBe('INIT');
  });

  it('supervisors and admins can read status, but only the owner device uploads', async () => {
    const sup = await session(app, db, { role: 'SUPERVISOR' });
    const otherSup = await session(app, db, { role: 'SUPERVISOR' });
    const admin = await session(app, db, { role: 'ADMIN' });
    const agent = await session(app, db, { supervisorId: sup.agent.id });
    const u = makeUpload(1000);
    await uploadAll(agent.accessToken, u);

    expect((await statusOf(sup.accessToken, u.id)).status).toBe(200);
    expect((await statusOf(admin.accessToken, u.id)).status).toBe(200);
    expect((await statusOf(otherSup.accessToken, u.id)).status).toBe(404);
    expect((await complete(sup.accessToken, u.id)).status).toBe(403);
    expect((await complete(admin.accessToken, u.id)).status).toBe(403);
  });

  it('the same agent on a different device cannot touch the upload', async () => {
    const s = await session(app, db);
    const u = makeUpload(1000);
    await uploadAll(s.accessToken, u);
    const other = await db.device.create({
      data: { agentId: s.agent.id, deviceId: `dev-${randomUUID()}`, model: 'P', status: 'ACTIVE' },
    });
    const family = randomUUID();
    await db.refreshToken.create({
      data: {
        familyId: family,
        tokenHash: hashToken(newRefreshToken()),
        deviceId: other.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const t = testTokens().signAccess({
      agentId: s.agent.id,
      deviceRowId: other.id,
      familyId: family,
    });
    expect((await complete(t, u.id)).status).toBe(403);
  });

  it('web (viewer) sessions cannot upload', async () => {
    const sup = await createAgent(db, { role: 'SUPERVISOR' });
    const web = await db.device.create({
      data: {
        agentId: sup.id,
        deviceId: `web-${randomUUID()}`,
        model: 'Browser',
        kind: 'WEB',
        status: 'ACTIVE',
      },
    });
    const family = randomUUID();
    await db.refreshToken.create({
      data: {
        familyId: family,
        tokenHash: hashToken(newRefreshToken()),
        deviceId: web.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const t = testTokens().signAccess({ agentId: sup.id, deviceRowId: web.id, familyId: family });
    const res = await init(t, makeUpload(100).body);
    expect(res.status).toBe(403);
  });
});
