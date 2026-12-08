import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { Express } from 'express';
import request from 'supertest';
import type { Db } from '../../src/shared/db.js';
import {
  PASSWORD,
  buildApp,
  createAgent,
  createDevice,
  freshIp,
  loginAs,
  session,
  testDb,
} from './fixtures.js';

let db: Db;
let app: Express;

beforeAll(() => {
  db = testDb();
  // These tests cover the device-approval flow, so approval is on here.
  app = buildApp(db, { config: { REQUIRE_DEVICE_APPROVAL: 'true' } }).app;
});
afterAll(async () => {
  await db.$disconnect();
});

const me = (token: string) => request(app).get('/auth/me').set('Authorization', `Bearer ${token}`);
const refresh = (refreshToken: string) =>
  request(app).post('/auth/refresh').set('X-Forwarded-For', freshIp()).send({ refreshToken });

describe('login + device approval', () => {
  it('registers a new device as PENDING_APPROVAL and issues no tokens', async () => {
    const agent = await createAgent(db);
    const res = await loginAs(app, agent.email, 'brand-new-device-01');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('DEVICE_PENDING_APPROVAL');
    expect(res.body.accessToken).toBeUndefined();
    const dev = await db.device.findFirst({ where: { agentId: agent.id } });
    expect(dev?.status).toBe('PENDING_APPROVAL');
    expect(
      await db.auditLog.count({ where: { actorId: agent.id, action: 'DEVICE_REGISTERED' } }),
    ).toBe(1);
  });

  it('issues tokens for an ACTIVE device and audits the login', async () => {
    const s = await session(app, db);
    expect(s.accessToken).toBeTruthy();
    expect(s.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await db.refreshToken.findMany({ where: { deviceId: s.device.id } });
    expect(stored).toHaveLength(1);
    expect(stored[0]!.tokenHash).not.toBe(s.refreshToken); // only the hash is stored
    expect((await me(s.accessToken)).status).toBe(200);
    expect(
      await db.auditLog.count({ where: { actorId: s.agent.id, action: 'LOGIN_SUCCESS' } }),
    ).toBe(1);
  });

  it('gives identical responses for unknown email and wrong password', async () => {
    const agent = await createAgent(db);
    const device = await createDevice(db, agent.id);
    const wrong = await loginAs(app, agent.email, device.deviceId, 'wrong-password-123');
    const unknown = await loginAs(app, 'nobody@example.com', device.deviceId);
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error).toEqual(unknown.body.error);
  });

  it('rejects inactive agents', async () => {
    const agent = await createAgent(db, { isActive: false });
    const device = await createDevice(db, agent.id);
    expect((await loginAs(app, agent.email, device.deviceId)).status).toBe(401);
  });

  it('rejects unknown fields in the login body', async () => {
    const res = await request(app).post('/auth/login').send({
      email: 'a@example.com',
      password: 'x',
      deviceId: 'device-123',
      deviceModel: 'P',
      role: 'ADMIN',
    });
    expect(res.status).toBe(400);
  });
});

describe('lockout', () => {
  it('locks the account for 15 minutes after 5 failed logins', async () => {
    const agent = await createAgent(db);
    const device = await createDevice(db, agent.id);
    for (let i = 0; i < 5; i++) {
      const r = await loginAs(app, agent.email, device.deviceId, 'wrong-password-123');
      expect(r.status).toBe(401);
    }
    const locked = await db.agent.findUniqueOrThrow({ where: { id: agent.id } });
    expect(locked.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    expect(locked.lockedUntil!.getTime()).toBeLessThanOrEqual(Date.now() + 15 * 60_000);

    // The correct password is refused while locked, with the same generic error.
    const r = await loginAs(app, agent.email, device.deviceId, PASSWORD);
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(await db.auditLog.count({ where: { actorId: agent.id, action: 'LOGIN_LOCKED' } })).toBe(
      1,
    );

    // After the lock expires, the correct password works again.
    await db.agent.update({
      where: { id: agent.id },
      data: { lockedUntil: new Date(Date.now() - 1000) },
    });
    expect((await loginAs(app, agent.email, device.deviceId, PASSWORD)).status).toBe(200);
  });

  it('rate-limits login to 5/min per IP+email', async () => {
    const agent = await createAgent(db);
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await request(app)
        .post('/auth/login')
        .set('X-Forwarded-For', ip)
        .send({ email: agent.email, password: 'nope', deviceId: 'device-xyz-1', deviceModel: 'P' });
      statuses.push(r.status);
    }
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses[5]).toBe(429);
  });
});

describe('refresh rotation + reuse detection', () => {
  it('rotates the refresh token on every use', async () => {
    const s = await session(app, db);
    const r1 = await refresh(s.refreshToken);
    expect(r1.status).toBe(200);
    expect(r1.body.refreshToken).not.toBe(s.refreshToken);
    const r2 = await refresh(r1.body.refreshToken);
    expect(r2.status).toBe(200);
    expect((await me(r2.body.accessToken)).status).toBe(200);
  });

  it('reusing an old refresh token revokes the whole family', async () => {
    const s = await session(app, db);
    const r1 = await refresh(s.refreshToken);
    expect(r1.status).toBe(200);

    // Attacker replays the original (already rotated) token.
    const replay = await refresh(s.refreshToken);
    expect(replay.status).toBe(401);

    // The legitimate latest token and all access tokens of the family are now dead.
    expect((await refresh(r1.body.refreshToken)).status).toBe(401);
    expect((await me(r1.body.accessToken)).status).toBe(401);
    expect((await me(s.accessToken)).status).toBe(401);
    const live = await db.refreshToken.count({
      where: { deviceId: s.device.id, revokedAt: null },
    });
    expect(live).toBe(0);
    expect(
      await db.auditLog.count({ where: { actorId: s.agent.id, action: 'REFRESH_REUSE_DETECTED' } }),
    ).toBe(1);
  });

  it('rejects unknown and expired refresh tokens', async () => {
    expect((await refresh('A'.repeat(43))).status).toBe(401);
    const s = await session(app, db);
    await db.refreshToken.updateMany({
      where: { deviceId: s.device.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await refresh(s.refreshToken)).status).toBe(401);
  });
});

describe('device binding + revocation', () => {
  it('rejects a revoked device immediately with a wipe signal', async () => {
    const s = await session(app, db);
    expect((await me(s.accessToken)).status).toBe(200);
    await db.device.update({ where: { id: s.device.id }, data: { status: 'REVOKED' } });

    const res = await me(s.accessToken);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: 'DEVICE_REVOKED', wipe: true });

    const r = await refresh(s.refreshToken);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('DEVICE_REVOKED');

    const l = await loginAs(app, s.agent.email, s.device.deviceId);
    expect(l.status).toBe(403);
    expect(l.body.error.wipe).toBe(true);
  });

  it('rejects tokens once the agent is deactivated', async () => {
    const s = await session(app, db);
    await db.agent.update({ where: { id: s.agent.id }, data: { isActive: false } });
    expect((await me(s.accessToken)).status).toBe(401);
  });

  it('logout invalidates access and refresh tokens immediately', async () => {
    const s = await session(app, db);
    const out = await request(app)
      .post('/auth/logout')
      .set('Authorization', `Bearer ${s.accessToken}`);
    expect(out.status).toBe(204);
    expect((await me(s.accessToken)).status).toBe(401);
    expect((await refresh(s.refreshToken)).status).toBe(401);
  });

  it('rejects missing or malformed bearer tokens', async () => {
    expect((await request(app).get('/auth/me')).status).toBe(401);
    expect((await me('garbage')).status).toBe(401);
  });
});

describe('REQUIRE_DEVICE_APPROVAL=false (the default)', () => {
  it('lets a new phone sign in straight away, audited and still revocable', async () => {
    const open = buildApp(db).app; // default config: no approval needed
    const agent = await createAgent(db);
    const res = await loginAs(open, agent.email, 'brand-new-phone-02');
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();
    const dev = await db.device.findFirstOrThrow({ where: { agentId: agent.id } });
    expect(dev.status).toBe('ACTIVE');
    expect(
      await db.auditLog.count({ where: { actorId: agent.id, action: 'DEVICE_REGISTERED' } }),
    ).toBe(1);

    // An admin can still revoke it: the next request gets DEVICE_REVOKED + wipe.
    await db.device.update({ where: { id: dev.id }, data: { status: 'REVOKED' } });
    const me = await request(open)
      .get('/auth/me')
      .set('Authorization', `Bearer ${res.body.accessToken as string}`);
    expect(me.status).toBe(403);
    expect(me.body.error).toMatchObject({ code: 'DEVICE_REVOKED', wipe: true });
    expect((await loginAs(open, agent.email, 'brand-new-phone-02')).status).toBe(403);
  });
});
