import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import request from 'supertest';
import type { Db } from '../../src/shared/db.js';
import { buildApp, session, testDb } from './fixtures.js';
import { uploadRecording } from './flows.js';

let db: Db;
let app: Express;
let dataDir: string;

beforeAll(async () => {
  db = testDb();
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'callsync-mine-'));
  app = buildApp(db, { config: { DATA_DIR: dataDir } }).app;
});
afterAll(async () => {
  await db.$disconnect();
  await rm(dataDir, { recursive: true, force: true });
});

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const bytes = (r: request.Request) =>
  r.buffer(true).parse((res, cb) => {
    const c: Buffer[] = [];
    res.on('data', (x: Buffer) => c.push(x));
    res.on('end', () => {
      cb(null, Buffer.concat(c));
    });
  });

/** Upload as a fresh agent and return that agent's access token too. */
async function mine() {
  const up = await uploadRecording(app, db);
  const dev = await db.device.findFirstOrThrow({ where: { agentId: up.agent.id } });
  const s = await session(app, db); // a second, unrelated agent
  const owner = await request(app)
    .post('/auth/login')
    .set(
      'X-Forwarded-For',
      `10.77.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`,
    )
    .send({
      email: up.agent.email,
      password: 'correct-horse-battery-staple',
      deviceId: dev.deviceId,
      deviceModel: 'Pixel 9',
    });
  return { ...up, ownerToken: owner.body.accessToken as string, otherToken: s.accessToken };
}

describe('my recordings (owner only)', () => {
  it('lists only my own uploaded recordings, with masked numbers', async () => {
    const m = await mine();
    const res = await request(app).get('/me/recordings').set(bearer(m.ownerToken));
    expect(res.status).toBe(200);
    const items = res.body.items as { id: string }[];
    expect(items.map((x) => x.id)).toEqual([m.id]);
    expect(res.body.items[0]).toMatchObject({ direction: 'OUTGOING', phoneMasked: '07******51' });
    expect(JSON.stringify(res.body)).not.toContain('0771234551');
    const other = await request(app).get('/me/recordings').set(bearer(m.otherToken));
    expect(other.body.items).toEqual([]);
  });

  it('plays my own recording (full and seek), audited', async () => {
    const m = await mine();
    const full = await bytes(
      request(app).get(`/me/recordings/${m.id}/audio`).set(bearer(m.ownerToken)),
    );
    expect(full.status).toBe(200);
    expect((full.body as Buffer).equals(m.audio)).toBe(true);
    const part = await bytes(
      request(app)
        .get(`/me/recordings/${m.id}/audio`)
        .set(bearer(m.ownerToken))
        .set('Range', 'bytes=100-199'),
    );
    expect(part.status).toBe(206);
    expect((part.body as Buffer).equals(m.audio.subarray(100, 200))).toBe(true);
    expect(
      await db.auditLog.count({ where: { resourceId: m.id, action: 'RECORDING_PLAYED' } }),
    ).toBe(1);
  });

  it("never plays someone else's recording, not even for admins", async () => {
    const m = await mine();
    const admin = await session(app, db, { role: 'ADMIN' });
    const unknown = await request(app)
      .get(`/me/recordings/${randomUUID()}/audio`)
      .set(bearer(m.otherToken));
    for (const t of [m.otherToken, admin.accessToken]) {
      const r = await request(app).get(`/me/recordings/${m.id}/audio`).set(bearer(t));
      expect(r.status).toBe(404);
      expect(r.body.error).toEqual(unknown.body.error);
    }
    expect((await request(app).get(`/me/recordings/${m.id}/audio`)).status).toBe(401);
  });

  it('says "expired" only to the owner after retention', async () => {
    const m = await mine();
    await db.recording.delete({ where: { id: m.id } });
    await db.deletedRecording.create({ data: { id: m.id, agentId: m.agent.id } });
    expect(
      (await request(app).get(`/me/recordings/${m.id}/audio`).set(bearer(m.ownerToken))).status,
    ).toBe(410);
    expect(
      (await request(app).get(`/me/recordings/${m.id}/audio`).set(bearer(m.otherToken))).status,
    ).toBe(404);
  });
});
