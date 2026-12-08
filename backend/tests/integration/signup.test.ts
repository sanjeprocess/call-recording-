import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import type { Db } from '../../src/shared/db.js';
import { buildApp, freshIp, testDb } from './fixtures.js';

let db: Db;
let app: Express;

beforeAll(() => {
  db = testDb();
  app = buildApp(db).app;
});
afterAll(async () => {
  await db.$disconnect();
});

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(200, 7),
]);

function signupBody(over: Record<string, unknown> = {}) {
  return {
    name: 'Nimal Perera',
    email: `new-${randomUUID()}@example.com`,
    password: 'a-long-password-123',
    phoneNumbers: ['0771234551', '+94112345678'],
    deviceId: `phone-${randomUUID()}`,
    deviceModel: 'Pixel 9',
    ...over,
  };
}
const signup = (body: object, a: Express = app) =>
  request(a).post('/auth/signup').set('X-Forwarded-For', freshIp()).send(body);
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

describe('self sign-up', () => {
  it('creates an AGENT with phone numbers, signs in, and audits it', async () => {
    const body = signupBody({ email: `Mixed-${randomUUID()}@Example.com` });
    const res = await signup(body);
    expect(res.status).toBe(201);
    expect(res.body.accessToken).toBeTruthy();
    expect(res.body.agent).toMatchObject({ role: 'AGENT', displayName: 'Nimal Perera' });
    const a = await db.agent.findUniqueOrThrow({ where: { email: body.email.toLowerCase() } });
    expect(a.role).toBe('AGENT');
    expect(a.phoneNumbers).toEqual(['0771234551', '+94112345678']);
    expect(a.passwordHash).not.toContain('a-long-password');
    expect(await db.auditLog.count({ where: { actorId: a.id, action: 'ACCOUNT_CREATED' } })).toBe(
      1,
    );
    // The same account can log in normally afterwards.
    const login = await request(app).post('/auth/login').set('X-Forwarded-For', freshIp()).send({
      email: body.email,
      password: body.password,
      deviceId: body.deviceId,
      deviceModel: 'Pixel 9',
    });
    expect(login.status).toBe(200);
  });

  it('can never choose a role, and validates every field', async () => {
    expect((await signup({ ...signupBody(), role: 'ADMIN' })).status).toBe(400);
    for (const bad of [
      { phoneNumbers: [] },
      { phoneNumbers: ['1', '2', '3', '4'] },
      { phoneNumbers: ['0771234551', '0771234551'] },
      { phoneNumbers: ['077-123; DROP'] },
      { password: 'short' },
      { name: '' },
      { name: 'a\u0000b' },
      { email: 'not-an-email' },
    ]) {
      const r = await signup(signupBody(bad));
      expect([JSON.stringify(bad), r.status]).toEqual([JSON.stringify(bad), 400]);
    }
  });

  it('refuses a duplicate email', async () => {
    const body = signupBody();
    expect((await signup(body)).status).toBe(201);
    const again = await signup({ ...body, deviceId: `phone-${randomUUID()}` });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('follows the device-approval and sign-up switches', async () => {
    const strict = buildApp(db, { config: { REQUIRE_DEVICE_APPROVAL: 'true' } }).app;
    const r = await signup(signupBody(), strict);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('DEVICE_PENDING_APPROVAL');
    expect(r.body.accessToken).toBeUndefined();

    const closed = buildApp(db, { config: { ALLOW_SIGNUP: 'false' } }).app;
    const body = signupBody();
    const c = await signup(body, closed);
    expect(c.status).toBe(403);
    expect(c.body.error.code).toBe('SIGNUP_DISABLED');
    expect(await db.agent.count({ where: { email: body.email } })).toBe(0);
  });
});

describe('profile', () => {
  it('reads and updates name and phone numbers', async () => {
    const s = await signup(signupBody());
    const t = s.body.accessToken as string;
    const me = await request(app).get('/me/profile').set(bearer(t));
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({
      name: 'Nimal Perera',
      phoneNumbers: ['0771234551', '+94112345678'],
      hasAvatar: false,
    });
    expect(me.body.passwordHash).toBeUndefined();

    const upd = await request(app)
      .patch('/me/profile')
      .set(bearer(t))
      .send({ name: 'Nimal P.', phoneNumbers: ['0719998887'] });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ name: 'Nimal P.', phoneNumbers: ['0719998887'] });
    expect(
      (await request(app).patch('/me/profile').set(bearer(t)).send({ role: 'ADMIN' })).status,
    ).toBe(400);
    expect((await request(app).patch('/me/profile').set(bearer(t)).send({})).status).toBe(400);
  });

  it('stores a real PNG/JPEG photo and serves it only to its owner', async () => {
    const s = await signup(signupBody());
    const t = s.body.accessToken as string;
    expect((await request(app).get('/me/avatar').set(bearer(t))).status).toBe(404);

    const up = await request(app)
      .put('/me/avatar')
      .set(bearer(t))
      .set('Content-Type', 'image/png')
      .send(PNG);
    expect(up.status).toBe(204);
    const got = await request(app).get('/me/avatar').set(bearer(t)).buffer(true);
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toBe('image/png');
    expect(Buffer.from(got.body as Buffer).equals(PNG)).toBe(true);
    expect((await request(app).get('/me/profile').set(bearer(t))).body.hasAvatar).toBe(true);

    // Not an image (despite the header), too large, wrong type, no session.
    const fake = await request(app)
      .put('/me/avatar')
      .set(bearer(t))
      .set('Content-Type', 'image/png')
      .send(Buffer.from('<svg onload=alert(1)>'));
    expect(fake.status).toBe(415);
    const big = await request(app)
      .put('/me/avatar')
      .set(bearer(t))
      .set('Content-Type', 'image/jpeg')
      .send(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(400 * 1024)]));
    expect(big.status).toBe(413);
    expect(
      (
        await request(app)
          .put('/me/avatar')
          .set(bearer(t))
          .set('Content-Type', 'image/svg+xml')
          .send('<svg/>')
      ).status,
    ).toBe(400);
    expect((await request(app).get('/me/avatar')).status).toBe(401);
  });
});
