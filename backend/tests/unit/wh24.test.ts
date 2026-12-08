import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { ApiKeyAuth, OAuthClientCredentials } from '../../src/shared/wh24/auth.js';
import { Wh24Client } from '../../src/shared/wh24/client.js';
import { Wh24ConfigError, parseWh24Settings } from '../../src/shared/wh24/config.js';
import { Wh24Error } from '../../src/shared/wh24/errors.js';
import { assertTemplateVars, getPath, render } from '../../src/shared/wh24/template.js';
import { MAX_ATTEMPTS, backoffDelayMs } from '../../src/worker/backoff.js';
import { MockWh24, testWh24File } from '../helpers/mockWh24.js';

const mock = new MockWh24();
let base: string;
beforeAll(async () => {
  base = await mock.start();
});
afterAll(async () => {
  await mock.stop();
});
beforeEach(() => {
  mock.reset();
});

const env = (o: Record<string, string> = {}) => ({
  NODE_ENV: 'test',
  WH24_AUTH_MODE: 'apikey',
  WORKHUB24_API_BASE_URL: 'https://wh.example.test',
  WORKHUB24_WORKFLOW_ID: 'w1',
  WH24_ALERT_WORKFLOW_ID: 'walert',
  ...o,
});

function parsedFile(o: Record<string, unknown> = {}) {
  return parseWh24Settings(env(), testWh24File(o)).file;
}

describe('templates', () => {
  it('renders strings, keeps types for whole placeholders, and nests', () => {
    const out = render(
      {
        t: 'Call {{direction}} {{phoneMasked}}',
        n: '{{durationSec}}',
        z: '{{contactName}}',
        a: ['{{recordingId}}'],
      },
      {
        direction: 'INCOMING',
        phoneMasked: '07******51',
        durationSec: 61,
        contactName: null,
        recordingId: 'r1',
      },
    );
    expect(out).toEqual({ t: 'Call INCOMING 07******51', n: 61, z: null, a: ['r1'] });
  });

  it('cannot change the JSON structure through values', () => {
    const out = render({ t: '{{contactName}} x' }, { contactName: '","admin":true,"x":"' });
    expect(Object.keys(out as object)).toEqual(['t']);
  });

  it('rejects unknown variables and placeholders in keys', () => {
    expect(() => {
      assertTemplateVars({ t: '{{password}}' }, ['recordingId'], 'card');
    }).toThrow(/password/);
    expect(() => {
      assertTemplateVars({ '{{recordingId}}': 'x' }, ['recordingId'], 'card');
    }).toThrow();
  });

  it('reads dotted paths', () => {
    expect(getPath({ data: { items: [{ id: 7 }] } }, 'data.items.0.id')).toBe(7);
    expect(getPath({ a: 1 }, 'a.b')).toBeUndefined();
  });
});

describe('config', () => {
  it('accepts a complete config', () => {
    const s = parseWh24Settings(env(), testWh24File());
    expect(s.env.WH24_ATTACH_AUDIO).toBe(false);
    expect(s.file.cardIdPath).toBe('id');
  });

  it('rejects the example placeholders, unknown keys and unknown template vars', () => {
    expect(() => parseWh24Settings(env(), testWh24File({ card: { '<FIELD_KEY>': 'x' } }))).toThrow(
      Wh24ConfigError,
    );
    expect(() =>
      parseWh24Settings(env(), testWh24File({ cardsPath: '/<X>/{workflowId}' })),
    ).toThrow(Wh24ConfigError);
    expect(() => parseWh24Settings(env(), testWh24File({ extra: 1 }))).toThrow(Wh24ConfigError);
    expect(() =>
      parseWh24Settings(env(), testWh24File({ card: { t: '{{passwordHash}}' } })),
    ).toThrow(/passwordHash/);
    expect(() => parseWh24Settings(env(), testWh24File({ cardsPath: '/no/placeholder' }))).toThrow(
      Wh24ConfigError,
    );
  });

  it('enforces https in production and cross-field requirements', () => {
    expect(() =>
      parseWh24Settings(
        env({ NODE_ENV: 'production', WORKHUB24_API_BASE_URL: 'http://wh.example.test' }),
        testWh24File(),
      ),
    ).toThrow(/https/);
    expect(() => parseWh24Settings(env({ WH24_AUTH_MODE: 'oauth' }), testWh24File())).toThrow(
      /WH24_CLIENT_ID/,
    );
    expect(() =>
      parseWh24Settings(env({ WH24_ATTACH_AUDIO: 'true' }), testWh24File({ attachment: null })),
    ).toThrow(/attachment/);
    expect(() =>
      parseWh24Settings(env({ WH24_DEDUP_LOOKUP: 'true' }), testWh24File({ dedupLookup: null })),
    ).toThrow(/dedupLookup/);
  });

  it('never echoes secret values in errors', () => {
    try {
      parseWh24Settings(env({ WH24_CLIENT_ID: '', WH24_AUTH_MODE: 'oauth' }), testWh24File());
    } catch (err) {
      expect((err as Error).message).not.toMatch(/secret/i);
    }
  });
});

describe('auth providers', () => {
  it('API key goes into the configured header', async () => {
    expect(await new ApiKeyAuth('k123', 'X-Api-Key', '').headers()).toEqual({
      'X-Api-Key': 'k123',
    });
  });

  it('OAuth caches the token and refreshes 60 s before expiry (single flight)', async () => {
    let now = 1_000_000;
    mock.tokenExpiresIn = 300;
    const auth = new OAuthClientCredentials({
      tokenUrl: `${base}/oauth/token`,
      clientId: 'cid',
      clientSecret: 'csecret',
      style: 'json',
      fetch,
      now: () => now,
    });
    const [a, b] = await Promise.all([auth.headers(), auth.headers()]);
    expect(a).toEqual({ Authorization: 'Bearer tok-1' });
    expect(b).toEqual(a);
    now += 200_000; // still > 60 s left
    expect(await auth.headers()).toEqual(a);
    now += 50_000; // within the 60 s margin
    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-2' });
    const tokenCalls = mock.requests.filter((r) => r.path === '/oauth/token');
    expect(tokenCalls).toHaveLength(2);
    expect(JSON.parse(tokenCalls[0]!.body.toString())).toEqual({
      client_id: 'cid',
      client_secret: 'csecret',
      grant_type: 'client_credentials',
    });
    mock.tokenExpiresIn = 3600;
  });

  it('OAuth form style uses Basic auth (Cognito)', async () => {
    const auth = new OAuthClientCredentials({
      tokenUrl: `${base}/oauth/token`,
      clientId: 'cid',
      clientSecret: 'csecret',
      style: 'form',
      fetch,
    });
    await auth.headers();
    const req = mock.requests[0]!;
    expect(req.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(req.headers.authorization).toBe(
      `Basic ${Buffer.from('cid:csecret').toString('base64')}`,
    );
    expect(req.body.toString()).toBe('grant_type=client_credentials');
  });

  it('a failed token request is a sanitised Wh24Error', async () => {
    mock.override = (r) =>
      r.path === '/oauth/token'
        ? { status: 400, json: { error: 'invalid_client', secret: 'leak' } }
        : undefined;
    const auth = new OAuthClientCredentials({
      tokenUrl: `${base}/oauth/token`,
      clientId: 'cid',
      clientSecret: 'csecret',
      style: 'json',
      fetch,
    });
    const err = await auth.headers().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Wh24Error);
    expect((err as Wh24Error).retryable).toBe(false);
    expect((err as Error).message).toBe('token request failed: HTTP 400');
  });
});

describe('client', () => {
  function client(file = parsedFile()) {
    const auth = new OAuthClientCredentials({
      tokenUrl: `${base}/oauth/token`,
      clientId: 'cid',
      clientSecret: 'csecret',
      style: 'json',
      fetch,
    });
    return new Wh24Client(base, file, auth);
  }

  it('creates a card from the template and returns its id', async () => {
    const id = await client().createCard(
      'w1',
      { title: '{{recordingId}}' },
      { recordingId: 'r-1' },
    );
    expect(id).toBe('card-1');
    const req = mock.requests.find((r) => r.path === '/api/wf/w1/cards')!;
    expect(req.headers.authorization).toBe('Bearer tok-1');
    expect(JSON.parse(req.body.toString())).toEqual({ title: 'r-1' });
  });

  it('re-authenticates once on 401', async () => {
    let first = true;
    mock.override = (r) => {
      if (r.path.endsWith('/cards') && first) {
        first = false;
        return { status: 401 };
      }
      return undefined;
    };
    expect(await client().createCard('w1', { t: 'x' }, {})).toBe('card-1');
    expect(mock.requests.filter((r) => r.path === '/oauth/token')).toHaveLength(2);
  });

  it('classifies failures and never includes response bodies', async () => {
    const c = client();
    for (const [status, retryable] of [
      [500, true],
      [503, true],
      [429, true],
      [400, false],
      [403, false],
      [404, false],
    ] as const) {
      mock.override = (r) =>
        r.path.endsWith('/cards') ? { status, json: { detail: '+94771234551 secret' } } : undefined;
      const err = (await c.createCard('w1', {}, {}).catch((e: unknown) => e)) as Wh24Error;
      expect(err).toBeInstanceOf(Wh24Error);
      expect([status, err.retryable]).toEqual([status, retryable]);
      expect(err.message).toBe(`POST failed: HTTP ${status}`);
    }
    const down = new Wh24Client('http://127.0.0.1:1', parsedFile(), new ApiKeyAuth('k'));
    const net = (await down.createCard('w1', {}, {}).catch((e: unknown) => e)) as Wh24Error;
    expect(net.retryable).toBe(true);
    expect(net.message).toBe('POST failed (network)');
  });

  it('rejects a response without an id (non-retryable)', async () => {
    mock.override = (r) =>
      r.path.endsWith('/cards') ? { status: 200, json: { ok: true } } : undefined;
    const err = (await client()
      .createCard('w1', {}, {})
      .catch((e: unknown) => e)) as Wh24Error;
    expect(err.retryable).toBe(false);
  });

  it('finds an existing card through the dedup lookup', async () => {
    mock.existingCards.set('rid-1', 'card-77');
    expect(await client().findCardByRecordingId('rid-1')).toBe('card-77');
    expect(await client().findCardByRecordingId('rid-2')).toBeNull();
  });

  it('streams an attachment as multipart/form-data with the exact bytes', async () => {
    const audio = randomBytes(300_000);
    await client().uploadAttachment(
      'card-9',
      {
        filename: 'r.m4a',
        mimeType: 'audio/mp4',
        size: audio.length,
        stream: Readable.from([audio.subarray(0, 1000), audio.subarray(1000)]),
      },
      { recordingId: 'rid-9' },
    );
    const req = mock.requests.find((r) => r.path === '/api/cards/card-9/files')!;
    const ct = req.headers['content-type']!;
    const boundary = /boundary=(.+)$/.exec(ct)![1]!;
    expect(Number(req.headers['content-length'])).toBe(req.body.length);
    const text = req.body.toString('latin1');
    expect(text).toContain(`name="recording"\r\n\r\nrid-9\r\n`);
    expect(text).toContain('name="file"; filename="r.m4a"\r\nContent-Type: audio/mp4\r\n\r\n');
    const start = req.body.indexOf('\r\n\r\n', req.body.indexOf('filename=')) + 4;
    const end = req.body.lastIndexOf(Buffer.from(`\r\n--${boundary}--`));
    expect(req.body.subarray(start, end).equals(audio)).toBe(true);
  });
});

describe('backoff', () => {
  it('doubles from 30 s, caps at 30 min, and uses full jitter', () => {
    const max = () => 0.999999;
    const ceil = [1, 2, 3, 4, 5, 6, 7].map((n) => backoffDelayMs(n, undefined, max));
    expect(ceil.map((ms) => Math.round(ms / 1000))).toEqual([30, 60, 120, 240, 480, 960, 1800]);
    expect(backoffDelayMs(20, undefined, max)).toBeLessThanOrEqual(30 * 60_000);
    expect(backoffDelayMs(3, undefined, () => 0)).toBe(0);
    expect(backoffDelayMs(3, undefined, () => 0.5)).toBe(60_000);
    expect(() => backoffDelayMs(0)).toThrow(RangeError);
    expect(MAX_ATTEMPTS).toBe(8);
  });
});

describe('cards with the recording inside (cardFileField)', () => {
  it('sends the template fields and the audio in one multipart request', async () => {
    const file = parseWh24Settings(
      env({ WH24_ATTACH_AUDIO: 'true' }),
      testWh24File({ cardFileField: 'callRecordingForMP3', attachment: null }),
    ).file;
    const c = new Wh24Client(base, file, new ApiKeyAuth('k'));
    const audio = randomBytes(150_000);
    const id = await c.createCardWithFile(
      'w1',
      { title: 'Customer call {{phoneMasked}}' },
      { phoneMasked: '07******51' },
      {
        filename: 'r.m4a',
        mimeType: 'audio/mp4',
        size: audio.length,
        stream: Readable.from([audio.subarray(0, 7000), audio.subarray(7000)]),
      },
    );
    expect(id).toBe('card-1');
    const [card] = mock.multipartCardsFor('w1');
    expect(card!.fields).toEqual({ title: 'Customer call 07******51' });
    expect(card!.files.callRecordingForMP3!.filename).toBe('r.m4a');
    expect(card!.files.callRecordingForMP3!.type).toBe('audio/mp4');
    expect(card!.files.callRecordingForMP3!.bytes.equals(audio)).toBe(true);
  });

  it('needs WH24_ATTACH_AUDIO=true (the worker must read the audio)', () => {
    expect(() =>
      parseWh24Settings(env(), testWh24File({ cardFileField: 'callRecordingForMP3' })),
    ).toThrow(/cardFileField/);
    const s = parseWh24Settings(
      env({ WH24_ATTACH_AUDIO: 'true' }),
      testWh24File({ cardFileField: 'callRecordingForMP3', attachment: null }),
    );
    expect(s.file.cardFileField).toBe('callRecordingForMP3');
  });
});
