import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import {
  KeyUnwrapError,
  generateDataKey,
  unwrapDataKey,
  wrapDataKey,
} from '../../src/shared/crypto/envelope.js';
import {
  CryptoIntegrityError,
  EncryptStream,
  EncryptedFile,
  SEGMENT_SIZE,
  TAG_BYTES,
  encodeHeader,
} from '../../src/shared/crypto/segmentedGcm.js';
import { Keyring } from '../../src/shared/crypto/keyring.js';

/** Flip the lowest bit of one byte. */
const flip = (b: Buffer, i: number): void => {
  b.writeUInt8(b.readUInt8(i) ^ 1, i);
};

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'callsync-crypto-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface Sealed {
  file: string;
  key: Buffer;
  id: string;
  plain: Buffer;
  finalTag: Buffer;
}

/** Encrypt `plain` to a file, feeding it in uneven pieces to exercise buffering. */
async function seal(plain: Buffer, id = randomUUID(), key = generateDataKey()): Promise<Sealed> {
  const file = path.join(dir, `${randomUUID()}.enc`);
  const enc = new EncryptStream({
    dataKey: key,
    recordingId: id,
    keyId: 'k1',
    noncePrefix: randomBytes(8),
  });
  const pieces: Buffer[] = [];
  for (let o = 0; o < plain.length;) {
    const n = Math.min(plain.length - o, 1 + Math.floor(Math.random() * 100_000));
    pieces.push(plain.subarray(o, o + n));
    o += n;
  }
  await pipeline(Readable.from(pieces), enc, createWriteStream(file));
  return { file, key, id, plain, finalTag: enc.finalTag };
}

async function readAll(r: Readable): Promise<Buffer> {
  const out: Buffer[] = [];
  for await (const c of r) out.push(c as Buffer);
  return Buffer.concat(out);
}

async function decrypt(
  s: Sealed,
  opts: { id?: string; key?: Buffer; start?: number; end?: number } = {},
) {
  const f = await EncryptedFile.open(s.file, {
    dataKey: opts.key ?? s.key,
    recordingId: opts.id ?? s.id,
    expectedSize: s.plain.length,
  });
  try {
    return await readAll(f.createReadStream(opts.start, opts.end));
  } finally {
    await f.close();
  }
}

describe('segmented AES-256-GCM', () => {
  it.each([1, 100, SEGMENT_SIZE - 1, SEGMENT_SIZE, SEGMENT_SIZE + 1, 3 * SEGMENT_SIZE, 1_000_003])(
    'round-trips %i bytes',
    async (size) => {
      const s = await seal(randomBytes(size));
      expect((await decrypt(s)).equals(s.plain)).toBe(true);
    },
  );

  it('produces the expected file size and never stores plaintext', async () => {
    const plain = Buffer.alloc(3 * SEGMENT_SIZE + 10, 0x41);
    const s = await seal(plain);
    const bytes = await readFile(s.file);
    const header = encodeHeader('k1', Buffer.alloc(8)).length;
    expect(bytes.length).toBe(header + plain.length + 4 * TAG_BYTES);
    expect(bytes.includes(Buffer.alloc(64, 0x41))).toBe(false);
    expect(bytes.subarray(bytes.length - TAG_BYTES).equals(s.finalTag)).toBe(true);
  });

  it('decrypts arbitrary ranges, including across segment boundaries', async () => {
    const s = await seal(randomBytes(5 * SEGMENT_SIZE + 123));
    const n = s.plain.length;
    const ranges: [number, number][] = [
      [0, 0],
      [0, n - 1],
      [n - 1, n - 1],
      [SEGMENT_SIZE - 1, SEGMENT_SIZE],
      [SEGMENT_SIZE, 2 * SEGMENT_SIZE - 1],
      [12_345, 3 * SEGMENT_SIZE + 77],
      [4 * SEGMENT_SIZE + 5, n - 1],
    ];
    for (const [a, b] of ranges) {
      const got = await decrypt(s, { start: a, end: b });
      expect(got.equals(s.plain.subarray(a, b + 1))).toBe(true);
    }
  });

  it('rejects invalid ranges', async () => {
    const s = await seal(randomBytes(1000));
    const f = await EncryptedFile.open(s.file, { dataKey: s.key, recordingId: s.id });
    expect(() => f.createReadStream(-1, 5)).toThrow(RangeError);
    expect(() => f.createReadStream(5, 4)).toThrow(RangeError);
    expect(() => f.createReadStream(0, 1000)).toThrow(RangeError);
    await f.close();
  });

  it('detects a tampered ciphertext byte', async () => {
    const s = await seal(randomBytes(3 * SEGMENT_SIZE));
    const bytes = await readFile(s.file);
    flip(bytes, bytes.length - SEGMENT_SIZE); // inside the last segment
    await writeFile(s.file, bytes);
    await expect(decrypt(s)).rejects.toBeInstanceOf(CryptoIntegrityError);
    // Earlier, untouched segments still verify on their own (range reads).
    const ok = await decrypt(s, { start: 0, end: SEGMENT_SIZE - 1 });
    expect(ok.equals(s.plain.subarray(0, SEGMENT_SIZE))).toBe(true);
  });

  it('detects a tampered header', async () => {
    const s = await seal(randomBytes(1000));
    const bytes = await readFile(s.file);
    flip(bytes, 10); // nonce prefix
    await writeFile(s.file, bytes);
    await expect(decrypt(s)).rejects.toBeInstanceOf(CryptoIntegrityError);
  });

  it('detects truncation at a segment boundary (final flag)', async () => {
    const s = await seal(randomBytes(3 * SEGMENT_SIZE + 500));
    const header = encodeHeader('k1', Buffer.alloc(8)).length;
    await truncate(s.file, header + 3 * (SEGMENT_SIZE + TAG_BYTES)); // drop the last segment
    const f = await EncryptedFile.open(s.file, { dataKey: s.key, recordingId: s.id });
    await expect(readAll(f.createReadStream())).rejects.toBeInstanceOf(CryptoIntegrityError);
    await f.close();
    // And the DB-known size catches it before any read.
    await expect(decrypt(s)).rejects.toBeInstanceOf(CryptoIntegrityError);
  });

  it('detects truncation in the middle of a segment', async () => {
    const s = await seal(randomBytes(2 * SEGMENT_SIZE));
    const bytes = await readFile(s.file);
    await writeFile(s.file, bytes.subarray(0, bytes.length - 7));
    const f = await EncryptedFile.open(s.file, { dataKey: s.key, recordingId: s.id });
    await expect(readAll(f.createReadStream())).rejects.toBeInstanceOf(CryptoIntegrityError);
    await f.close();
  });

  it('detects reordered segments', async () => {
    const s = await seal(randomBytes(3 * SEGMENT_SIZE + 1));
    const bytes = await readFile(s.file);
    const h = encodeHeader('k1', Buffer.alloc(8)).length;
    const seg = SEGMENT_SIZE + TAG_BYTES;
    const a = Buffer.from(bytes.subarray(h, h + seg));
    bytes.copy(bytes, h, h + seg, h + 2 * seg);
    a.copy(bytes, h + seg);
    await writeFile(s.file, bytes);
    await expect(decrypt(s)).rejects.toBeInstanceOf(CryptoIntegrityError);
  });

  it('rejects a file swapped in from another recording (same key)', async () => {
    const key = generateDataKey();
    const a = await seal(randomBytes(2000), randomUUID(), key);
    await expect(decrypt(a, { id: randomUUID() })).rejects.toBeInstanceOf(CryptoIntegrityError);
  });

  it('rejects the wrong data key', async () => {
    const s = await seal(randomBytes(2000));
    await expect(decrypt(s, { key: generateDataKey() })).rejects.toBeInstanceOf(
      CryptoIntegrityError,
    );
  });

  it('rejects files that are not in this format', async () => {
    const file = path.join(dir, 'junk.enc');
    await writeFile(file, randomBytes(500));
    await expect(
      EncryptedFile.open(file, { dataKey: generateDataKey(), recordingId: randomUUID() }),
    ).rejects.toBeInstanceOf(CryptoIntegrityError);
  });
});

describe('envelope (data key wrapping)', () => {
  const master = randomBytes(32);
  const id = randomUUID();

  it('wraps and unwraps', () => {
    const dk = generateDataKey();
    const w = wrapDataKey(dk, master, 'k1', id);
    expect(w).toHaveLength(61);
    expect(w.includes(dk)).toBe(false);
    expect(unwrapDataKey(w, master, 'k1', id).equals(dk)).toBe(true);
  });

  it('fails with the wrong master key, key id or recording id, or a modified blob', () => {
    const w = wrapDataKey(generateDataKey(), master, 'k1', id);
    expect(() => unwrapDataKey(w, randomBytes(32), 'k1', id)).toThrow(KeyUnwrapError);
    expect(() => unwrapDataKey(w, master, 'k2', id)).toThrow(KeyUnwrapError);
    expect(() => unwrapDataKey(w, master, 'k1', randomUUID())).toThrow(KeyUnwrapError);
    const bad = Buffer.from(w);
    flip(bad, 20);
    expect(() => unwrapDataKey(bad, master, 'k1', id)).toThrow(KeyUnwrapError);
    expect(() => unwrapDataKey(w.subarray(1), master, 'k1', id)).toThrow(KeyUnwrapError);
  });
});

describe('keyring', () => {
  it('requires the current key and 32-byte keys with safe ids', () => {
    expect(() => new Keyring({ a: randomBytes(32) }, 'b')).toThrow();
    expect(() => new Keyring({ a: randomBytes(16) }, 'a')).toThrow();
    expect(() => new Keyring({ '../x': randomBytes(32) }, '../x')).toThrow();
    const k = new Keyring({ a: randomBytes(32), b: randomBytes(32) }, 'b');
    expect(k.current().id).toBe('b');
    expect(() => k.get('zzz')).toThrow();
  });
});
