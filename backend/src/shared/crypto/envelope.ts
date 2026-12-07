/**
 * Envelope encryption: each recording has its own random 256-bit data key, which is
 * stored only in wrapped (encrypted) form, under a master key identified by keyId.
 *
 * Wrapped format (61 bytes): version(1) | iv(12) | ciphertext(32) | tag(16)
 * AAD binds the wrapped key to its master keyId and its recordingId, so a wrapped key
 * cannot be moved to another recording or presented under another key id.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { uuidBytes } from './ids.js';

export const DATA_KEY_BYTES = 32;
export const MASTER_KEY_BYTES = 32;
const WRAP_VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
export const WRAPPED_KEY_BYTES = 1 + IV_BYTES + DATA_KEY_BYTES + TAG_BYTES;

export class KeyUnwrapError extends Error {
  constructor() {
    super('Data key could not be unwrapped');
    this.name = 'KeyUnwrapError';
  }
}

function aad(keyId: string, recordingId: string): Buffer {
  return Buffer.concat([
    Buffer.from('callsync:dek:v1\0', 'ascii'),
    Buffer.from(keyId, 'ascii'),
    Buffer.from([0]),
    uuidBytes(recordingId),
  ]);
}

function assertKey(key: Buffer, len: number, what: string): void {
  if (key.length !== len) throw new Error(`${what} must be ${len} bytes`);
}

export function generateDataKey(): Buffer {
  return randomBytes(DATA_KEY_BYTES);
}

export function wrapDataKey(
  dataKey: Buffer,
  masterKey: Buffer,
  keyId: string,
  recordingId: string,
): Buffer {
  assertKey(dataKey, DATA_KEY_BYTES, 'data key');
  assertKey(masterKey, MASTER_KEY_BYTES, 'master key');
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', masterKey, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad(keyId, recordingId));
  const ct = Buffer.concat([cipher.update(dataKey), cipher.final()]);
  return Buffer.concat([Buffer.from([WRAP_VERSION]), iv, ct, cipher.getAuthTag()]);
}

export function unwrapDataKey(
  wrapped: Uint8Array,
  masterKey: Buffer,
  keyId: string,
  recordingId: string,
): Buffer {
  assertKey(masterKey, MASTER_KEY_BYTES, 'master key');
  const w = Buffer.from(wrapped);
  if (w.length !== WRAPPED_KEY_BYTES || w[0] !== WRAP_VERSION) throw new KeyUnwrapError();
  const iv = w.subarray(1, 1 + IV_BYTES);
  const ct = w.subarray(1 + IV_BYTES, 1 + IV_BYTES + DATA_KEY_BYTES);
  const tag = w.subarray(1 + IV_BYTES + DATA_KEY_BYTES);
  try {
    const d = createDecipheriv('aes-256-gcm', masterKey, iv, { authTagLength: TAG_BYTES });
    d.setAAD(aad(keyId, recordingId));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]);
  } catch {
    throw new KeyUnwrapError();
  }
}
