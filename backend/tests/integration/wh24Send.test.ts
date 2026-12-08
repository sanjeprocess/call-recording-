import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import type { PgBoss } from 'pg-boss';
import request from 'supertest';
import type { Keyring } from '../../src/shared/crypto/keyring.js';
import type { Db } from '../../src/shared/db.js';
import { PgBossQueue, QUEUES, startBoss, type Wh24SendJob } from '../../src/shared/queue.js';
import { resolveRecordingPath } from '../../src/shared/storage/paths.js';
import { ApiKeyAuth } from '../../src/shared/wh24/auth.js';
import { Alerter } from '../../src/shared/wh24/alerts.js';
import { Wh24Client } from '../../src/shared/wh24/client.js';
import { parseWh24Settings } from '../../src/shared/wh24/config.js';
import { Wh24SendProcessor, type Wh24SendDeps } from '../../src/worker/jobs/wh24Send.js';
import { MockWh24, testWh24File } from '../helpers/mockWh24.js';
import { captureLogger, silentLogger } from '../helpers/testEnv.js';
import { APP_DB_URL } from './dbEnv.js';
import { buildApp, session, testDb } from './fixtures.js';

const mock = new MockWh24();
let db: Db;
let app: Express;
let keyring: Keyring;
let dataDir: string;
let client: Wh24Client;

beforeAll(async () => {
  db = testDb();
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'callsync-wh24-'));
  const built = buildApp(db, { config: { DATA_DIR: dataDir } });
  app = built.app;
  keyring = built.keyring;
  const base = await mock.start();
  const s = parseWh24Settings(
    {
      NODE_ENV: 'test',
      WH24_AUTH_MODE: 'apikey',
      WORKHUB24_API_BASE_URL: base,
      WORKHUB24_WORKFLOW_ID: 'w1',
      WH24_ALERT_WORKFLOW_ID: 'walert',
    },
    testWh24File(),
  );
  client = new Wh24Client(base, s.file, new ApiKeyAuth('test-key'));
});
afterAll(async () => {
  await mock.stop();
  await db.$disconnect();
  await rm(dataDir, { recursive: true, force: true });
});
beforeEach(() => {
  mock.reset();
});

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** Upload a real recording through the API, so it is encrypted and UPLOADED. */
async function uploaded(size = 70_000): Promise<{ id: string; audio: Buffer }> {
  const s = await session(app, db);
  const audio = randomBytes(size);
  const id = randomUUID();
  const t = { Authorization: `Bearer ${s.accessToken}` };
  const init = await request(app)
    .post('/recordings/init')
    .set(t)
    .send({
      recordingId: id,
      mimeType: 'audio/mp4',
      fileSize: size,
      totalChunks: 1,
      sha256: sha(audio),
      phoneNumber: '0771234551',
      direction: 'INCOMING',
      durationSec: 42,
      contactName: 'Customer B',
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
  return { id, audio };
}

interface Harness {
  processor: Wh24SendProcessor;
  retries: { id: string; attempt: number; delayMs: number }[];
}

function harness(o: Partial<Wh24SendDeps> = {}, logger = silentLogger()): Harness {
  const retries: Harness['retries'] = [];
  const processor = new Wh24SendProcessor({
    db,
    client,
    alerter: new Alerter(
      client,
      'walert',
      { title: '{{alertKind}}', message: '{{alertMessage}}' },
      logger,
    ),
    logger,
    workflowId: 'w1',
    cardTemplate: testWh24File().card as Wh24SendDeps['cardTemplate'],
    publicBaseUrl: 'https://calls.example.test',
    dedupLookup: false,
    scheduleRetry: (id, attempt, delayMs) => {
      retries.push({ id, attempt, delayMs });
      return Promise.resolve();
    },
    random: () => 0.5,
    ...o,
  });
  return { processor, retries };
}

const rec = (id: string) => db.recording.findUniqueOrThrow({ where: { id } });

describe('wh24-send: card creation', () => {
  it('creates one card with the mapped fields and marks DONE', async () => {
    const { id } = await uploaded();
    const h = harness();
    expect(await h.processor.process(id)).toBe('done');

    const cards = mock.cardsFor('w1');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toEqual({
      title: 'Call INCOMING 07******51 - Test User',
      link: `https://calls.example.test/r/${id}`,
      rid: id,
      phone: '0771234551',
      seconds: 42,
    });
    expect(mock.requests[0]!.headers.authorization).toBe('Bearer test-key');
    const r = await rec(id);
    expect(r.status).toBe('DONE');
    expect(r.wh24CardId).toBe('card-1');
    expect(r.lastError).toBeNull();
  });

  it('a second run (duplicate job) creates no second card', async () => {
    const { id } = await uploaded();
    const h = harness();
    expect(await h.processor.process(id)).toBe('done');
    expect(await h.processor.process(id)).toBe('skipped');
    // Even if the status were reset, the stored card id prevents a new card.
    await db.recording.update({ where: { id }, data: { status: 'UPLOADED' } });
    expect(await h.processor.process(id)).toBe('done');
    expect(mock.cardsFor('w1')).toHaveLength(1);
  });

  it('two concurrent runs create exactly one card (row lock, SKIP LOCKED)', async () => {
    const { id } = await uploaded();
    mock.override = (r) =>
      r.path.endsWith('/cards')
        ? { status: 201, json: { id: 'card-slow' }, delayMs: 400 }
        : undefined;
    const h = harness();
    const results = await Promise.all([h.processor.process(id), h.processor.process(id)]);
    expect(results.sort()).toEqual(['done', 'locked']);
    expect(mock.cardsFor('w1')).toHaveLength(1);
  });

  it('dedup lookup reuses a card created before a crash', async () => {
    const { id } = await uploaded();
    mock.existingCards.set(id, 'card-from-before-crash');
    const h = harness({ dedupLookup: true });
    expect(await h.processor.process(id)).toBe('done');
    expect(mock.cardsFor('w1')).toHaveLength(0);
    expect((await rec(id)).wh24CardId).toBe('card-from-before-crash');
  });

  it('ignores deleted and not-yet-uploaded recordings', async () => {
    const h = harness();
    expect(await h.processor.process(randomUUID())).toBe('missing');
    const { id } = await uploaded();
    await db.recording.update({ where: { id }, data: { status: 'INIT' } });
    expect(await h.processor.process(id)).toBe('skipped');
    expect(mock.requests).toHaveLength(0);
  });
});

describe('wh24-send: retries and failure', () => {
  it('backs off on retryable errors and fails on the 8th attempt with an alert', async () => {
    const { id } = await uploaded();
    mock.override = (r) =>
      r.path === '/api/wf/w1/cards' ? { status: 503, json: { detail: 'down' } } : undefined;
    const h = harness();
    for (let i = 1; i <= 7; i++) expect(await h.processor.process(id)).toBe('retry_scheduled');
    // Deterministic schedule with random = 0.5: half of 30 s * 2^(n-1), capped at 30 min.
    expect(h.retries.map((r) => [r.attempt, r.delayMs / 1000])).toEqual([
      [1, 15],
      [2, 30],
      [3, 60],
      [4, 120],
      [5, 240],
      [6, 480],
      [7, 900],
    ]);
    expect((await rec(id)).status).toBe('UPLOADED');

    expect(await h.processor.process(id)).toBe('failed');
    const r = await rec(id);
    expect(r.status).toBe('WH24_FAILED');
    expect(r.retryCount).toBe(8);
    expect(r.lastError).toBe('POST failed: HTTP 503');
    expect(await db.auditLog.count({ where: { resourceId: id, action: 'WH24_FAILED' } })).toBe(1);
    const alerts = mock.cardsFor('walert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.title).toBe('WH24_FAILED');
    expect(String(alerts[0]!.message)).toContain(id);
    expect(String(alerts[0]!.message)).not.toContain('0771234551');
    // A failed recording is left alone until an admin retries it.
    expect(await h.processor.process(id)).toBe('skipped');
  });

  it('a non-retryable error fails immediately', async () => {
    const { id } = await uploaded();
    mock.override = (r) => (r.path === '/api/wf/w1/cards' ? { status: 400 } : undefined);
    const h = harness();
    expect(await h.processor.process(id)).toBe('failed');
    expect(h.retries).toHaveLength(0);
    expect((await rec(id)).lastError).toBe('POST failed: HTTP 400');
  });

  it('falls back to an error log when the alert itself cannot be delivered', async () => {
    const { id } = await uploaded();
    mock.override = () => ({ status: 400 });
    const cap = captureLogger('info');
    const h = harness({}, cap.logger);
    expect(await h.processor.process(id)).toBe('failed');
    const line = cap.lines().find((l) => l.includes('ALERT could not be delivered'));
    expect(line).toBeDefined();
    expect(line).not.toContain('0771234551');
    expect(cap.lines().join('\n')).not.toContain('test-key');
  });
});

describe('wh24-send: audio attachment (flag on)', () => {
  it('streams the decrypted audio to the card, then marks DONE', async () => {
    const { id, audio } = await uploaded(200_000);
    const h = harness({ attachment: { keyring, dataDir } });
    expect(await h.processor.process(id)).toBe('done');
    const up = mock.requests.find((r) => r.path === '/api/cards/card-1/files')!;
    expect(up).toBeDefined();
    const start = up.body.indexOf('\r\n\r\n', up.body.indexOf('filename=')) + 4;
    const end = up.body.lastIndexOf(Buffer.from('\r\n--'));
    expect(up.body.subarray(start, end).equals(audio)).toBe(true);
    expect(up.body.toString('latin1')).toContain(`filename="${id}.m4a"`);
    expect((await rec(id)).status).toBe('DONE');
  });

  it('an attachment failure keeps the card and retries only the attachment', async () => {
    const { id } = await uploaded();
    let failUpload = true;
    mock.override = (r) => (r.path.endsWith('/files') && failUpload ? { status: 502 } : undefined);
    const h = harness({ attachment: { keyring, dataDir } });
    expect(await h.processor.process(id)).toBe('retry_scheduled');
    expect((await rec(id)).status).toBe('SENT_TO_WH24');
    failUpload = false;
    expect(await h.processor.process(id)).toBe('done');
    expect(mock.cardsFor('w1')).toHaveLength(1);
  });

  it('a tampered stored file fails without retries', async () => {
    const { id } = await uploaded();
    const r = await rec(id);
    await writeFile(resolveRecordingPath(dataDir, r.filePath!), randomBytes(1000));
    const h = harness({ attachment: { keyring, dataDir } });
    expect(await h.processor.process(id)).toBe('failed');
    expect((await rec(id)).lastError).toBe('stored recording failed its integrity check');
  });
});

describe('wh24-send: card with the recording inside (cardFileField)', () => {
  it('creates one multipart card carrying the decrypted audio, then DONE', async () => {
    const { id, audio } = await uploaded(120_000);
    const s = parseWh24Settings(
      {
        NODE_ENV: 'test',
        WH24_AUTH_MODE: 'apikey',
        WORKHUB24_API_BASE_URL: mock.baseUrl,
        WORKHUB24_WORKFLOW_ID: 'w1',
        WH24_ALERT_WORKFLOW_ID: 'walert',
        WH24_ATTACH_AUDIO: 'true',
      },
      testWh24File({ cardFileField: 'callRecordingForMP3', attachment: null }),
    );
    const fileClient = new Wh24Client(mock.baseUrl, s.file, new ApiKeyAuth('test-key'));
    const h = harness({
      client: fileClient,
      cardWithFile: true,
      cardTemplate: { title: '{{phoneNumber}} · {{callType}}' },
      attachment: { keyring, dataDir },
    });
    expect(await h.processor.process(id)).toBe('done');
    const cards = mock.multipartCardsFor('w1');
    expect(cards).toHaveLength(1);
    expect(cards[0]!.fields.title).toBe('0771234551 · Customer call');
    expect(cards[0]!.files.callRecordingForMP3!.bytes.equals(audio)).toBe(true);
    expect(mock.requests.filter((r) => r.path.endsWith('/files'))).toHaveLength(0);
    const r = await rec(id);
    expect(r.status).toBe('DONE');
    expect(r.wh24CardId).toBe('card-1');
    // A second run creates nothing new.
    expect(await h.processor.process(id)).toBe('skipped');
    expect(mock.multipartCardsFor('w1')).toHaveLength(1);
  });
});

describe('wh24-send through pg-boss', () => {
  let boss: PgBoss;
  beforeAll(async () => {
    boss = await startBoss(APP_DB_URL, silentLogger(), { supervise: false });
  });
  afterAll(async () => {
    await boss.stop({ graceful: false, close: true });
  });

  it('a job enqueued at upload time is consumed and the card created', async () => {
    const { id } = await uploaded();
    // The fixture app uses a fake queue; enqueue for real, as the api does on complete.
    await db.$transaction(async (tx) => {
      await new PgBossQueue(boss).enqueueWh24Send(tx, id);
    });
    const h = harness();
    await boss.work<Wh24SendJob>(
      QUEUES.WH24_SEND,
      { batchSize: 1, pollingIntervalSeconds: 0.5 },
      async ([job]) => {
        if (job) await h.processor.process(job.data.recordingId);
      },
    );
    const deadline = Date.now() + 15_000;
    while ((await rec(id)).status !== 'DONE' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
    }
    expect((await rec(id)).status).toBe('DONE');
    expect(mock.cardsFor('w1')).toHaveLength(1);
    await boss.offWork(QUEUES.WH24_SEND);
  });
});
