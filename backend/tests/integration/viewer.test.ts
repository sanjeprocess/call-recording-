import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import request from 'supertest';
import type { Db } from '../../src/shared/db.js';
import { buildApp, createAgent, testDb } from './fixtures.js';
import { Jar, csrfFrom, uploadRecording, webLogin, webUser } from './flows.js';

let db: Db;
let app: Express;
let dataDir: string;

beforeAll(async () => {
  db = testDb();
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'callsync-viewer-'));
  app = buildApp(db, { config: { DATA_DIR: dataDir } }).app;
});
afterAll(async () => {
  await db.$disconnect();
  await rm(dataDir, { recursive: true, force: true });
});

const view = (url: string, jar?: Jar) =>
  request(app)
    .get(url)
    .set('Cookie', jar?.header() ?? '');
/** Page bodies differ only in their per-response CSRF token and CSP nonce. */
const normalise = (html: string) =>
  html.replace(/name="csrf" value="[^"]+"/g, 'csrf').replace(/nonce="[^"]+"/g, 'nonce');

describe('viewer: arriving from WorkHub24', () => {
  it('bounces once (meta refresh, no script) so SameSite=Strict cookies are sent', async () => {
    const id = randomUUID();
    const res = await view(`/r/${id}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain(`<meta http-equiv="refresh" content="0;url=/r/${id}?b=1">`);
    expect(res.text).not.toContain('<script');
    const csp = res.headers['content-security-policy'] as string;
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('script-src');
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('after the bounce, shows the same login page for real and unknown ids', async () => {
    const { id } = await uploadRecording(app, db);
    const real = await view(`/r/${id}?b=1`);
    const unknown = await view(`/r/${randomUUID()}?b=1`);
    expect(real.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(real.text).toContain('action="/viewer/login"');
    expect(real.text).toContain(`name="next" value="/r/${id}"`);
    expect(unknown.text).toContain('action="/viewer/login"');
  });

  it('escapes whatever id is in the URL', async () => {
    const res = await view(`/r/${encodeURIComponent('"><img src=x onerror=alert(1)>')}`);
    expect(res.text).not.toContain('<img src=x');
  });
});

describe('viewer: login', () => {
  it('signs a supervisor in with __Host- cookies and redirects to next', async () => {
    const sup = await createAgent(db, { role: 'SUPERVISOR' });
    const id = randomUUID();
    const { res, jar } = await webLogin(app, sup.email, { next: `/r/${id}` });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe(`/r/${id}`);
    const cookies = (res.headers['set-cookie'] as unknown as string[]).join('\n');
    for (const name of ['__Host-cs_at', '__Host-cs_rt', '__Host-cs_dev']) {
      expect(cookies).toMatch(
        new RegExp(`${name}=[^;]+; Path=/; Max-Age=\\d+; Secure; HttpOnly; SameSite=Strict`),
      );
    }
    expect(jar.cookies.has('__Host-cs_at')).toBe(true);
    const dev = await db.device.findFirst({ where: { agentId: sup.id } });
    expect(dev).toMatchObject({ kind: 'WEB', status: 'ACTIVE' });
  });

  it('reuses the same WEB device row for the same browser', async () => {
    const sup = await createAgent(db, { role: 'SUPERVISOR' });
    const first = await webLogin(app, sup.email);
    await webLogin(app, sup.email, { jar: first.jar });
    expect(await db.device.count({ where: { agentId: sup.id } })).toBe(1);
  });

  it('gives one generic error for wrong passwords and AGENT accounts', async () => {
    const sup = await createAgent(db, { role: 'SUPERVISOR' });
    const agent = await createAgent(db, { role: 'AGENT' });
    const wrong = await webLogin(app, sup.email, { password: 'wrong-password-123' });
    const asAgent = await webLogin(app, agent.email);
    for (const r of [wrong, asAgent]) {
      expect(r.res.status).toBe(401);
      expect(r.res.text).toContain('Email or password is incorrect');
      expect(r.jar.cookies.has('__Host-cs_at')).toBe(false);
    }
  });

  it('refuses POSTs without a valid CSRF token or from another site', async () => {
    const sup = await createAgent(db, { role: 'SUPERVISOR' });
    const page = await request(app).get('/viewer/login');
    const jar = new Jar();
    jar.store(page);
    const token = csrfFrom(page.text);
    const post = (headers: Record<string, string>, csrf: string, cookie = jar.header()) =>
      request(app)
        .post('/viewer/login')
        .set('Cookie', cookie)
        .set(headers)
        .type('form')
        .send({ email: sup.email, password: 'correct-horse-battery-staple', csrf });
    expect((await post({ 'Sec-Fetch-Site': 'same-origin' }, 'forged')).status).toBe(403);
    expect((await post({ 'Sec-Fetch-Site': 'same-origin' }, token, '')).status).toBe(403);
    expect((await post({ 'Sec-Fetch-Site': 'cross-site' }, token)).status).toBe(403);
    expect((await post({ Origin: 'https://evil.example' }, token)).status).toBe(403);
    expect((await post({ 'Sec-Fetch-Site': 'same-origin' }, token)).status).toBe(303);
  });

  it('never redirects off-site', async () => {
    const sup = await createAgent(db, { role: 'SUPERVISOR' });
    for (const next of [
      'https://evil.example/',
      '//evil.example',
      '/r/../admin',
      'javascript:alert(1)',
    ]) {
      const { res } = await webLogin(app, sup.email, { next });
      expect(res.headers.location).toBe('/viewer');
    }
  });
});

describe('viewer: recording page and RBAC', () => {
  it("shows the owner's supervisor the player, escaped, and audits the view", async () => {
    const { agent: sup, jar } = await webUser(app, db);
    const { id } = await uploadRecording(app, db, {
      supervisorId: sup.id,
      contactName: '<script>alert(1)</script>',
    });
    const res = await view(`/r/${id}`, jar);
    expect(res.status).toBe(200);
    expect(res.text).toContain(`<audio controls preload="metadata" src="/r/${id}/audio">`);
    expect(res.text).toContain('07******51');
    expect(res.text).not.toContain('0771234551');
    expect(res.text).not.toContain('<script>alert(1)</script>');
    expect(res.text).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(await db.auditLog.count({ where: { resourceId: id, action: 'RECORDING_VIEWED' } })).toBe(
      1,
    );
  });

  it('gives other supervisors and unknown ids the identical 404 page', async () => {
    const { agent: owner } = await webUser(app, db);
    const other = await webUser(app, db);
    const { id } = await uploadRecording(app, db, { supervisorId: owner.id });
    const denied = await view(`/r/${id}`, other.jar);
    const unknown = await view(`/r/${randomUUID()}`, other.jar);
    const junk = await view('/r/not-a-uuid', other.jar);
    expect(denied.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(junk.status).toBe(404);
    expect(normalise(denied.text)).toBe(normalise(unknown.text));
    expect(normalise(junk.text)).toBe(normalise(unknown.text));
  });

  it('admins can view any recording', async () => {
    const { jar } = await webUser(app, db, 'ADMIN');
    const { id } = await uploadRecording(app, db);
    expect((await view(`/r/${id}`, jar)).status).toBe(200);
  });

  it('expired recordings: 410 for authorized users only, 404 for everyone else', async () => {
    const { agent: sup, jar } = await webUser(app, db);
    const other = await webUser(app, db);
    const { id, agent } = await uploadRecording(app, db, { supervisorId: sup.id });
    await db.recording.delete({ where: { id } });
    await db.deletedRecording.create({ data: { id, agentId: agent.id } });

    const gone = await view(`/r/${id}`, jar);
    expect(gone.status).toBe(410);
    expect(gone.text).toContain('Recording expired');
    const hidden = await view(`/r/${id}`, other.jar);
    expect(hidden.status).toBe(404);
    expect(normalise(hidden.text)).toBe(
      normalise((await view(`/r/${randomUUID()}`, other.jar)).text),
    );
    expect((await view(`/r/${id}/audio`, jar)).status).toBe(410);
    expect((await view(`/r/${id}/audio`, other.jar)).status).toBe(404);
  });
});

describe('viewer: audio streaming', () => {
  it('streams the full file and single byte ranges; rejects bad ranges with 416', async () => {
    const { agent: sup, jar } = await webUser(app, db);
    const { id, audio } = await uploadRecording(app, db, { supervisorId: sup.id, size: 200_003 });
    const get = (range?: string) => {
      const r = request(app).get(`/r/${id}/audio`).set('Cookie', jar.header());
      if (range) r.set('Range', range);
      return r.buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          cb(null, Buffer.concat(chunks));
        });
      });
    };

    const full = await get();
    expect(full.status).toBe(200);
    expect(full.headers['content-type']).toBe('audio/mp4');
    expect(full.headers['accept-ranges']).toBe('bytes');
    expect(full.headers['cache-control']).toBe('no-store');
    expect((full.body as Buffer).equals(audio)).toBe(true);

    const mid = await get('bytes=65000-140000');
    expect(mid.status).toBe(206);
    expect(mid.headers['content-range']).toBe(`bytes 65000-140000/${audio.length}`);
    expect((mid.body as Buffer).equals(audio.subarray(65000, 140001))).toBe(true);

    const tail = await get('bytes=-500');
    expect((tail.body as Buffer).equals(audio.subarray(audio.length - 500))).toBe(true);
    const open = await get('bytes=199000-');
    expect((open.body as Buffer).equals(audio.subarray(199000))).toBe(true);

    for (const bad of [
      `bytes=${audio.length}-`,
      'bytes=0-1,5-6',
      'bytes=9-3',
      'items=0-1',
      'bytes=-0',
    ]) {
      const r = await get(bad);
      expect([bad, r.status]).toEqual([bad, 416]);
      expect(r.headers['content-range']).toBe(`bytes */${audio.length}`);
    }
    // Plays (requests starting at byte 0) are audited; seeks are not.
    expect(await db.auditLog.count({ where: { resourceId: id, action: 'RECORDING_PLAYED' } })).toBe(
      1,
    );
  });

  it('requires a signed-in, authorized viewer', async () => {
    const { id } = await uploadRecording(app, db);
    expect((await view(`/r/${id}/audio`)).status).toBe(404);
    const other = await webUser(app, db);
    expect((await view(`/r/${id}/audio`, other.jar)).status).toBe(404);
  });
});

describe('viewer: session lifecycle', () => {
  it('refreshes an expired access cookie from the refresh cookie (shared between parallel requests)', async () => {
    const { agent: sup, jar } = await webUser(app, db);
    const { id } = await uploadRecording(app, db, { supervisorId: sup.id });
    jar.cookies.delete('__Host-cs_at');
    const [a, b] = await Promise.all([view(`/r/${id}`, jar), view(`/r/${id}/audio`, jar)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    jar.store(a);
    expect(jar.cookies.has('__Host-cs_at')).toBe(true);
    expect((await view(`/r/${id}`, jar)).status).toBe(200);
    expect(
      await db.auditLog.count({ where: { actorId: sup.id, action: 'REFRESH_REUSE_DETECTED' } }),
    ).toBe(0);
  });

  it('logout ends the session and clears the cookies', async () => {
    const { jar } = await webUser(app, db);
    const home = await view('/viewer', jar);
    expect(home.status).toBe(200);
    const res = await request(app)
      .post('/viewer/logout')
      .set('Cookie', jar.header())
      .set('Sec-Fetch-Site', 'same-origin')
      .type('form')
      .send({ csrf: csrfFrom(home.text) });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/viewer/login');
    const stale = new Jar();
    for (const [k, v] of jar.cookies) stale.cookies.set(k, v);
    jar.store(res);
    expect(jar.cookies.has('__Host-cs_at')).toBe(false);
    // The old cookies no longer work either (session revoked server-side).
    expect((await view('/viewer', stale)).status).toBe(303);
  });
});
