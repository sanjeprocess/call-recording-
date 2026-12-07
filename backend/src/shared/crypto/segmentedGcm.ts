/**
 * Segmented AES-256-GCM file format.
 *
 * A single GCM stream over a whole file can't be authenticated before plaintext is
 * released, and can't seek. So plaintext is split into 64 KiB segments, each sealed
 * separately. Every segment is verified before any of its bytes are released.
 *
 * File layout:
 *   header:  magic "CSYN"(4) | version(1) | segmentSize u32 BE(4) | noncePrefix(8)
 *            | keyIdLen(1) | keyId(ascii)
 *   segments: ciphertext(<= segmentSize) | tag(16), repeated
 *
 * nonce(i) = noncePrefix(8) | u32 BE i
 * AAD(i)   = recordingId(16 raw bytes) | u32 BE i | finalFlag(1) | header bytes
 *
 * This prevents: segment reordering (index), truncation (only the last segment is
 * sealed with final=1), moving a file to another recording (recordingId), and header
 * tampering (header in AAD). The last plaintext segment holds 1..segmentSize bytes
 * (0 only for an empty file).
 */
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { assertKeyId, uuidBytes } from './ids.js';

export const SEGMENT_SIZE = 64 * 1024;
export const TAG_BYTES = 16;
export const NONCE_PREFIX_BYTES = 8;
const MAGIC = Buffer.from('CSYN', 'ascii');
const FORMAT_VERSION = 1;
const FIXED_HEADER_BYTES = MAGIC.length + 1 + 4 + NONCE_PREFIX_BYTES + 1;
export const MAX_HEADER_BYTES = FIXED_HEADER_BYTES + 63;
const ENC_SEGMENT_BYTES = SEGMENT_SIZE + TAG_BYTES;
const MAX_SEGMENTS = 0xffffffff;

/** Any failure to authenticate or parse encrypted data. Deliberately carries no detail. */
export class CryptoIntegrityError extends Error {
  constructor() {
    super('Encrypted data failed integrity verification');
    this.name = 'CryptoIntegrityError';
  }
}

export interface FileHeader {
  keyId: string;
  noncePrefix: Buffer;
  segmentSize: number;
  /** Exact header bytes, bound into every segment's AAD. */
  raw: Buffer;
}

export function encodeHeader(keyId: string, noncePrefix: Buffer): Buffer {
  assertKeyId(keyId);
  if (noncePrefix.length !== NONCE_PREFIX_BYTES) throw new Error('nonce prefix must be 8 bytes');
  const id = Buffer.from(keyId, 'ascii');
  const h = Buffer.alloc(FIXED_HEADER_BYTES + id.length);
  let o = MAGIC.copy(h, 0);
  h[o++] = FORMAT_VERSION;
  o = h.writeUInt32BE(SEGMENT_SIZE, o);
  o += noncePrefix.copy(h, o);
  h[o++] = id.length;
  id.copy(h, o);
  return h;
}

/** Parse a header from the start of `buf` (which may contain more bytes after it). */
export function parseHeader(buf: Buffer): FileHeader {
  if (buf.length < FIXED_HEADER_BYTES) throw new CryptoIntegrityError();
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new CryptoIntegrityError();
  if (buf[4] !== FORMAT_VERSION) throw new CryptoIntegrityError();
  const segmentSize = buf.readUInt32BE(5);
  if (segmentSize !== SEGMENT_SIZE) throw new CryptoIntegrityError();
  const noncePrefix = Buffer.from(buf.subarray(9, 9 + NONCE_PREFIX_BYTES));
  const idLen = buf[17] ?? 0;
  const end = FIXED_HEADER_BYTES + idLen;
  if (idLen === 0 || buf.length < end) throw new CryptoIntegrityError();
  const keyId = buf.subarray(FIXED_HEADER_BYTES, end).toString('ascii');
  try {
    assertKeyId(keyId);
  } catch {
    throw new CryptoIntegrityError();
  }
  return { keyId, noncePrefix, segmentSize, raw: Buffer.from(buf.subarray(0, end)) };
}

function nonceFor(prefix: Buffer, index: number): Buffer {
  const n = Buffer.alloc(12);
  prefix.copy(n, 0);
  n.writeUInt32BE(index, NONCE_PREFIX_BYTES);
  return n;
}

function aadFor(recId: Buffer, index: number, final: boolean, header: Buffer): Buffer {
  const b = Buffer.alloc(16 + 4 + 1);
  recId.copy(b, 0);
  b.writeUInt32BE(index, 16);
  b[20] = final ? 1 : 0;
  return Buffer.concat([b, header]);
}

interface SegmentCtx {
  key: Buffer;
  recId: Buffer;
  header: FileHeader;
}

function sealSegment(ctx: SegmentCtx, index: number, final: boolean, plain: Buffer): Buffer {
  if (index > MAX_SEGMENTS) throw new Error('too many segments');
  const c = createCipheriv('aes-256-gcm', ctx.key, nonceFor(ctx.header.noncePrefix, index), {
    authTagLength: TAG_BYTES,
  });
  c.setAAD(aadFor(ctx.recId, index, final, ctx.header.raw));
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}

function openSegment(ctx: SegmentCtx, index: number, final: boolean, sealed: Buffer): Buffer {
  if (sealed.length < TAG_BYTES || sealed.length > ENC_SEGMENT_BYTES) {
    throw new CryptoIntegrityError();
  }
  const ct = sealed.subarray(0, sealed.length - TAG_BYTES);
  try {
    const d = createDecipheriv('aes-256-gcm', ctx.key, nonceFor(ctx.header.noncePrefix, index), {
      authTagLength: TAG_BYTES,
    });
    d.setAAD(aadFor(ctx.recId, index, final, ctx.header.raw));
    d.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
    return Buffer.concat([d.update(ct), d.final()]);
  } catch {
    throw new CryptoIntegrityError();
  }
}

export interface EncryptOptions {
  dataKey: Buffer;
  recordingId: string;
  keyId: string;
  noncePrefix: Buffer;
}

/**
 * Transform: plaintext in, encrypted file bytes (header + segments) out.
 * The last full segment is held back until more data arrives or the input ends,
 * so the final flag is always set on exactly the last segment.
 */
export class EncryptStream extends Transform {
  readonly #ctx: SegmentCtx;
  #pending: Buffer = Buffer.alloc(0);
  #index = 0;
  #headerSent = false;
  #finalTag: Buffer | null = null;

  constructor(opts: EncryptOptions) {
    super();
    if (opts.dataKey.length !== 32) throw new Error('data key must be 32 bytes');
    this.#ctx = {
      key: opts.dataKey,
      recId: uuidBytes(opts.recordingId),
      header: parseHeader(encodeHeader(opts.keyId, opts.noncePrefix)),
    };
  }

  /** Tag of the final segment, available after the stream has finished. */
  get finalTag(): Buffer {
    if (!this.#finalTag) throw new Error('stream not finished');
    return this.#finalTag;
  }

  #sendHeader(): void {
    if (!this.#headerSent) {
      this.push(this.#ctx.header.raw);
      this.#headerSent = true;
    }
  }

  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback): void {
    try {
      this.#sendHeader();
      this.#pending = this.#pending.length ? Buffer.concat([this.#pending, chunk]) : chunk;
      while (this.#pending.length > SEGMENT_SIZE) {
        const seg = this.#pending.subarray(0, SEGMENT_SIZE);
        this.push(sealSegment(this.#ctx, this.#index++, false, seg));
        this.#pending = this.#pending.subarray(SEGMENT_SIZE);
      }
      cb();
    } catch (err) {
      cb(err as Error);
    }
  }

  override _flush(cb: TransformCallback): void {
    try {
      this.#sendHeader();
      const sealed = sealSegment(this.#ctx, this.#index++, true, this.#pending);
      this.#finalTag = Buffer.from(sealed.subarray(sealed.length - TAG_BYTES));
      this.push(sealed);
      this.#pending = Buffer.alloc(0);
      cb();
    } catch (err) {
      cb(err as Error);
    }
  }
}

/**
 * Read access to an encrypted file. Supports full and ranged decryption; only the
 * segments covering the requested range are read and verified.
 */
export class EncryptedFile {
  private constructor(
    private readonly fh: FileHandle,
    private readonly ctx: SegmentCtx,
    private readonly segmentCount: number,
    private readonly lastSealedBytes: number,
    /** Total plaintext size in bytes. */
    readonly plaintextSize: number,
  ) {}

  get keyId(): string {
    return this.ctx.header.keyId;
  }

  /**
   * Open and structurally check a file. `expectedSize` (from the DB) is compared with the
   * size implied by the file length, so a truncated or padded file is rejected up front.
   */
  static async open(
    path: string,
    opts: { dataKey: Buffer; recordingId: string; expectedSize?: number },
  ): Promise<EncryptedFile> {
    const fh = await open(path, 'r');
    try {
      const { size } = await fh.stat();
      const head = Buffer.alloc(Math.min(size, MAX_HEADER_BYTES));
      await fh.read(head, 0, head.length, 0);
      const header = parseHeader(head);
      const body = size - header.raw.length;
      if (body < TAG_BYTES) throw new CryptoIntegrityError();
      const segmentCount = Math.ceil(body / ENC_SEGMENT_BYTES);
      const lastSealedBytes = body - (segmentCount - 1) * ENC_SEGMENT_BYTES;
      if (lastSealedBytes < TAG_BYTES) throw new CryptoIntegrityError();
      const plaintextSize = body - segmentCount * TAG_BYTES;
      if (opts.expectedSize !== undefined && plaintextSize !== opts.expectedSize) {
        throw new CryptoIntegrityError();
      }
      const ctx = { key: opts.dataKey, recId: uuidBytes(opts.recordingId), header };
      return new EncryptedFile(fh, ctx, segmentCount, lastSealedBytes, plaintextSize);
    } catch (err) {
      await fh.close();
      throw err;
    }
  }

  /**
   * Decrypt plaintext bytes [start, end] (inclusive). Defaults to the whole file.
   * A segment that fails verification destroys the stream with CryptoIntegrityError
   * before any of its bytes are emitted.
   */
  createReadStream(start = 0, end = this.plaintextSize - 1): Readable {
    if (this.plaintextSize === 0) return Readable.from([]);
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end < start ||
      end >= this.plaintextSize
    ) {
      throw new RangeError('invalid range');
    }
    return Readable.from(this.#segments(start, end), { objectMode: false });
  }

  async *#segments(start: number, end: number): AsyncGenerator<Buffer> {
    const first = Math.floor(start / SEGMENT_SIZE);
    const last = Math.floor(end / SEGMENT_SIZE);
    const base = this.ctx.header.raw.length;
    for (let i = first; i <= last; i++) {
      const isFinal = i === this.segmentCount - 1;
      const len = isFinal ? this.lastSealedBytes : ENC_SEGMENT_BYTES;
      const sealed = Buffer.alloc(len);
      const { bytesRead } = await this.fh.read(sealed, 0, len, base + i * ENC_SEGMENT_BYTES);
      if (bytesRead !== len) throw new CryptoIntegrityError();
      const plain = openSegment(this.ctx, i, isFinal, sealed);
      const from = i === first ? start - i * SEGMENT_SIZE : 0;
      const to = i === last ? end - i * SEGMENT_SIZE + 1 : plain.length;
      if (to > plain.length) throw new CryptoIntegrityError();
      yield plain.subarray(from, to);
    }
  }

  async close(): Promise<void> {
    await this.fh.close();
  }
}
