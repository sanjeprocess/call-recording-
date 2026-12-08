import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import request from 'supertest';
import type { Db } from '../../src/shared/db.js';
import { FakeQueue } from '../helpers/fakeQueue.js';
import { PASSWORD, buildApp, createAgent, freshIp, loginAs, session, testDb } from './fixtures.js';
import { uploadRecording } from './flows.js';

let db: Db;
let app: Express;
let dataDir: string;
const queue = new FakeQueue();

beforeAll(async () => {
  db = testDb();
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'callsync-admin-'));
  app = buildApp(db, { config: { DATA_DIR: dataDir, REQUIRE_DEVICE_APPROVAL: 'true' }, queue }).app;
});
afterAll(async () => {
  await db.$disconnect();
  await rm(dataDir, { recursive: true, force: true });
});

async function apiLogin(role: 'ADMIN' | 'SUPERVISOR' | 'AGENT') {
  const a = await createAgent(db, { role });
  const res = await request(app)
    .post('/auth/web/login')
    .set('X-Forwarded-For', freshIp())
    .send({
      email: a.email,
      password: PASSWORD,
      deviceId: `tool-${randomUUID()}`,
      deviceModel: 'Postman',
    });
  return { agent: a, res, token: (res.body as { accessToken?: string }).accessToken ?? '' };
}
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

describe('admin: access', () => {
  it('/auth/web/login works for admins and refuses agents', async () => {
    expect((await apiLogin('ADMIN')).res.status).toBe(200);
    expect((await apiLogin('AGENT')).res.status).toBe(403);
  });

  it('only ADMIN may call /admin/*', async () => {
    const sup = await apiLogin('SUPERVISOR');
    const agent = await session(app, db);
    expect((await request(app).get('/admin/devices').set(bearer(sup.token))).status).toBe(403);
    expect((await request(app).get('/admin/devices').set(bearer(agent.accessToken))).status).toBe(
      403,
    );
    expect((await request(app).get('/admin/devices')).status).toBe(401);
  });

  it('rejects unknown query parameters and bad paging', async () => {
    const { token } = await apiLogin('ADMIN');
    for (const q of ['?role=ADMIN', '?pageSize=1000', '?page=0', '?status=WHATEVER']) {
      expect((await request(app).get(`/admin/recordings${q}`).set(bearer(token))).status).toBe(400);
    }
  });
});

describe('admin: device approval and revocation', () => {
  it('approves a pending device, after which the agent can log in', async () => {
    const { token, agent: admin } = await apiLogin('ADMIN');
    const agent = await createAgent(db);
    expect((await loginAs(app, agent.email, 'new-phone-0001')).status).toBe(403);

    const list = await request(app)
      .get('/admin/devices?status=PENDING_APPROVAL&kind=MOBILE&pageSize=100')
      .set(bearer(token));
    expect(list.status).toBe(200);
    const pending = (list.body.items as { id: string; agent: { id: string } }[]).find(
      (x) => x.agent.id === agent.id,
    );
    expect(pending).toBeDefined();

    const ok = await request(app)
      .post(`/admin/devices/${pending!.id}/approve`)
      .set(bearer(token))
      .send({});
    expect(ok.status).toBe(200);
    const dev = await db.device.findUniqueOrThrow({ where: { id: pending!.id } });
    expect(dev).toMatchObject({ status: 'ACTIVE', approvedById: admin.id });
    expect((await loginAs(app, agent.email, 'new-phone-0001')).status).toBe(200);
    expect(
      await db.auditLog.count({ where: { resourceId: dev.id, action: 'DEVICE_APPROVED' } }),
    ).toBe(1);

    expect(
      (await request(app).post(`/admin/devices/${dev.id}/approve`).set(bearer(token)).send({}))
        .status,
    ).toBe(409);
    expect(
      (
        await request(app)
          .post(`/admin/devices/${randomUUID()}/approve`)
          .set(bearer(token))
          .send({})
      ).status,
    ).toBe(404);
  });

  it('revoking a device kills its sessions at once and tells the app to wipe', async () => {
    const { token } = await apiLogin('ADMIN');
    const s = await session(app, db);
    const res = await request(app)
      .post(`/admin/devices/${s.device.id}/revoke`)
      .set(bearer(token))
      .send({});
    expect(res.status).toBe(200);
    const me = await request(app).get('/auth/me').set(bearer(s.accessToken));
    expect(me.status).toBe(403);
    expect(me.body.error).toMatchObject({ code: 'DEVICE_REVOKED', wipe: true });
    const refresh = await request(app)
      .post('/auth/refresh')
      .set('X-Forwarded-For', freshIp())
      .send({ refreshToken: s.refreshToken });
    expect(refresh.status).toBe(403);
    expect(await db.refreshToken.count({ where: { deviceId: s.device.id, revokedAt: null } })).toBe(
      0,
    );
    expect(
      (await request(app).post(`/admin/devices/${s.device.id}/revoke`).set(bearer(token)).send({}))
        .status,
    ).toBe(409);
  });
});

describe('admin: recordings', () => {
  it('lists recordings with masked numbers and filters by agent', async () => {
    const { token } = await apiLogin('ADMIN');
    const { id, agent } = await uploadRecording(app, db);
    const res = await request(app).get(`/admin/recordings?agentId=${agent.id}`).set(bearer(token));
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.items[0]).toMatchObject({ id, status: 'UPLOADED', phoneMasked: '07******51' });
    expect(JSON.stringify(res.body)).not.toContain('0771234551');
  });

  it('retries a failed WorkHub24 delivery: reset, re-enqueue with its own key, audit', async () => {
    const { token } = await apiLogin('ADMIN');
    const { id } = await uploadRecording(app, db);
    expect(
      (await request(app).post(`/admin/recordings/${id}/retry`).set(bearer(token)).send({})).status,
    ).toBe(409);
    await db.recording.update({
      where: { id },
      data: { status: 'WH24_FAILED', retryCount: 8, lastError: 'POST failed: HTTP 503' },
    });
    const res = await request(app)
      .post(`/admin/recordings/${id}/retry`)
      .set(bearer(token))
      .send({});
    expect(res.status).toBe(200);
    expect(await db.recording.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: 'UPLOADED',
      retryCount: 0,
      lastError: null,
    });
    expect(queue.keys.some((k) => k.startsWith(`${id}:admin:`))).toBe(true);
    expect(await db.auditLog.count({ where: { resourceId: id, action: 'RECORDING_RETRY' } })).toBe(
      1,
    );
    expect(
      (
        await request(app)
          .post(`/admin/recordings/${randomUUID()}/retry`)
          .set(bearer(token))
          .send({})
      ).status,
    ).toBe(404);
  });
});
