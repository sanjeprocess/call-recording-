import { describe, expect, it } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from '../../src/api/app.js';
import { errorHandler } from '../../src/api/middleware/errorHandler.js';
import { requestContext } from '../../src/api/middleware/requestContext.js';
import { handle } from '../../src/api/validate.js';
import type { Db } from '../../src/shared/db.js';
import { testTokens } from '../helpers/keys.js';
import { FakeQueue } from '../helpers/fakeQueue.js';
import { silentLogger, testConfig, testKeyring } from '../helpers/testEnv.js';

function makeApp(checks?: { db?: () => Promise<void>; storage?: () => Promise<void> }) {
  return createApp({
    config: testConfig(),
    logger: silentLogger(),
    db: {} as Db, // routes under test never touch the DB
    tokens: testTokens(),
    keyring: testKeyring(),
    queue: new FakeQueue(),
    checks: {
      db: checks?.db ?? (() => Promise.resolve()),
      storage: checks?.storage ?? (() => Promise.resolve()),
    },
  });
}

describe('health endpoints', () => {
  it('GET /health is minimal and public', async () => {
    const res = await request(makeApp()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('GET /health/ready reports ready when checks pass', async () => {
    const res = await request(makeApp()).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ready', checks: { db: 'ok', storage: 'ok' } });
  });

  it('GET /health/ready returns 503 without leaking error details', async () => {
    const app = makeApp({ db: () => Promise.reject(new Error('password auth failed for user x')) });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.db).toBe('fail');
    expect(JSON.stringify(res.body)).not.toContain('password');
  });

  it('rejects unknown query parameters', async () => {
    const res = await request(makeApp()).get('/health?debug=1');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('security headers', () => {
  it('sets helmet headers, HSTS, no-store and hides x-powered-by', async () => {
    const res = await request(makeApp()).get('/health');
    expect(res.headers['strict-transport-security']).toContain('max-age=63072000');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-request-id']).toBeDefined();
  });
});

describe('error handling', () => {
  it('returns JSON 404 for unknown routes', async () => {
    const res = await request(makeApp()).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error).toEqual({ code: 'NOT_FOUND', message: 'Not found' });
  });

  it('rejects JSON bodies over 100 KB with 413', async () => {
    const big = JSON.stringify({ x: 'a'.repeat(101 * 1024) });
    const res = await request(makeApp())
      .post('/health')
      .set('content-type', 'application/json')
      .send(big);
    expect(res.status).toBe(413);
  });

  it('returns 400 for malformed JSON without a stack trace', async () => {
    const res = await request(makeApp())
      .post('/health')
      .set('content-type', 'application/json')
      .send('{"a":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
    expect(JSON.stringify(res.body)).not.toMatch(/at .*\.(js|ts):\d+/);
  });

  it('hides internal error messages behind a generic 500', async () => {
    const app = express();
    app.use(requestContext(silentLogger()));
    app.get('/boom', () => {
      throw new Error('db connection string postgres://secret');
    });
    app.use(errorHandler);
    const res = await request(app).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.error).toEqual({ code: 'INTERNAL_ERROR', message: 'Internal server error' });
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });
});

describe('strict validation (handle)', () => {
  const app = express();
  app.use(requestContext(silentLogger()));
  app.use(express.json());
  app.post(
    '/things/:id',
    handle(
      {
        body: z.object({ name: z.string().max(10) }).strict(),
        params: z.object({ id: z.uuid() }).strict(),
      },
      (input, _req, res) => {
        res.json({ name: input.body.name, id: input.params.id });
      },
    ),
  );
  app.use(errorHandler);
  const id = '3f1c2a7e-8b4d-4c6e-9f00-1a2b3c4d5e6f';

  it('accepts a valid request', async () => {
    const res = await request(app).post(`/things/${id}`).send({ name: 'ok' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ name: 'ok', id });
  });

  it('rejects unknown body fields', async () => {
    const res = await request(app).post(`/things/${id}`).send({ name: 'ok', isAdmin: true });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects non-UUID params (path traversal attempt) without echoing input', async () => {
    const res = await request(app).post('/things/..%2F..%2Fetc%2Fpasswd').send({ name: 'ok' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain('passwd');
  });

  it('rejects unknown query parameters', async () => {
    const res = await request(app).post(`/things/${id}?role=admin`).send({ name: 'ok' });
    expect(res.status).toBe(400);
  });
});

describe('CORS', () => {
  it('allows configured origin', async () => {
    const res = await request(makeApp())
      .options('/health')
      .set('Origin', 'https://calls.example.test')
      .set('Access-Control-Request-Method', 'GET');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('https://calls.example.test');
  });

  it('refuses other origins', async () => {
    const res = await request(makeApp())
      .options('/health')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'GET');
    expect(res.status).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
