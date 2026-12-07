/** Higher-level flows shared by integration tests: real uploads and browser logins. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import type { Express } from 'express';
import request from 'supertest';
import type { Role } from '../../src/generated/prisma/enums.js';
import type { Db } from '../../src/shared/db.js';
import { PASSWORD, createAgent, session } from './fixtures.js';

export const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** Upload (and complete) a recording as a fresh agent, optionally under a supervisor. */
export async function uploadRecording(
  app: Express,
  db: Db,
  opts: { size?: number; supervisorId?: string | null; contactName?: string } = {},
) {
  const s = await session(app, db, { supervisorId: opts.supervisorId ?? null });
  const audio = randomBytes(opts.size ?? 150_000);
  const id = randomUUID();
  const t = { Authorization: `Bearer ${s.accessToken}` };
  const init = await request(app)
    .post('/recordings/init')
    .set(t)
    .send({
      recordingId: id,
      mimeType: 'audio/mp4',
      fileSize: audio.length,
      totalChunks: 1,
      sha256: sha(audio),
      phoneNumber: '0771234551',
      direction: 'OUTGOING',
      durationSec: 75,
      contactName: opts.contactName ?? 'Customer C',
    });
  expect(init.status).toBe(201);
  const put = await request(app)
    .put(`/recordings/${id}/chunks/0`)
    .set(t)
    .set('Content-Type', 'application/octet-stream')
    .set('X-Chunk-SHA256', sha(audio))
    .send(audio);
  expect(put.status).toBe(201);
  expect((await request(app).post(`/recordings/${id}/complete`).set(t).send({})).status).toBe(200);
  return { id, audio, agent: s.agent };
}

/** A tiny cookie jar for supertest. */
export class Jar {
  readonly cookies = new Map<string, string>();

  store(res: request.Response): void {
    const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
    for (const line of raw ?? []) {
      const [pair] = line.split(';');
      const i = pair!.indexOf('=');
      const name = pair!.slice(0, i);
      const value = pair!.slice(i + 1);
      if (/Max-Age=0/.test(line) || value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

export const csrfFrom = (html: string): string =>
  /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';

/** Sign in through the HTML form like a browser. Returns the jar and the final response. */
export async function webLogin(
  app: Express,
  email: string,
  opts: { password?: string; next?: string; jar?: Jar } = {},
) {
  const jar = opts.jar ?? new Jar();
  const page = await request(app)
    .get(`/viewer/login${opts.next ? `?next=${encodeURIComponent(opts.next)}` : ''}`)
    .set('Cookie', jar.header());
  jar.store(page);
  const res = await request(app)
    .post('/viewer/login')
    .set('Cookie', jar.header())
    .set('Sec-Fetch-Site', 'same-origin')
    .set(
      'X-Forwarded-For',
      `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
    )
    .type('form')
    .send({
      email,
      password: opts.password ?? PASSWORD,
      csrf: csrfFrom(page.text),
      next: opts.next ?? '',
    });
  jar.store(res);
  return { jar, res };
}

export async function webUser(app: Express, db: Db, role: Role = 'SUPERVISOR') {
  const agent = await createAgent(db, { role });
  const { jar, res } = await webLogin(app, agent.email);
  expect(res.status).toBe(303);
  return { agent, jar };
}
