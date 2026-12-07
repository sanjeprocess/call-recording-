/**
 * Master keys, loaded once at startup from MASTER_KEYS_DIR (mounted read-only).
 *
 *   <dir>/<keyId>.key   base64 of 32 random bytes, e.g. `openssl rand -base64 32`
 *
 * MASTER_KEY_ID names the key used to wrap NEW data keys. Older keys stay in the
 * directory until the rotation script has re-wrapped every data key that uses them.
 * Keys only ever live in memory; they are never logged.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { MASTER_KEY_BYTES } from './envelope.js';
import { KEY_ID_RE, assertKeyId } from './ids.js';
import { keyFilePath } from '../storage/paths.js';

export interface MasterKey {
  id: string;
  key: Buffer;
}

export class Keyring {
  readonly #keys: ReadonlyMap<string, Buffer>;
  readonly #currentId: string;

  constructor(keys: Record<string, Buffer>, currentId: string) {
    const map = new Map<string, Buffer>();
    for (const [id, key] of Object.entries(keys)) {
      assertKeyId(id);
      if (key.length !== MASTER_KEY_BYTES) throw new Error(`master key ${id} must be 32 bytes`);
      map.set(id, Buffer.from(key));
    }
    if (!map.has(currentId)) throw new Error(`current master key ${currentId} not found`);
    this.#keys = map;
    this.#currentId = currentId;
  }

  /** Key for wrapping new data keys. */
  current(): MasterKey {
    return { id: this.#currentId, key: this.get(this.#currentId) };
  }

  /** Key for unwrapping an existing data key. Throws for unknown ids. */
  get(id: string): Buffer {
    const key = this.#keys.get(id);
    if (!key) throw new Error('unknown master key id');
    return key;
  }

  ids(): string[] {
    return [...this.#keys.keys()];
  }
}

export interface LoadedKeyring {
  keyring: Keyring;
  /** Key files readable by group/other (POSIX only); the caller logs a warning. */
  looseFiles: string[];
}

function decodeKey(text: string, id: string): Buffer {
  const trimmed = text.trim();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(trimmed)) {
    throw new Error(`master key ${id}: expected base64 of exactly 32 bytes`);
  }
  return Buffer.from(trimmed, 'base64');
}

export function loadKeyring(dir: string, currentId: string): LoadedKeyring {
  assertKeyId(currentId);
  const keys: Record<string, Buffer> = {};
  const looseFiles: string[] = [];
  for (const name of readdirSync(dir)) {
    const m = /^(.+)\.key$/.exec(name);
    if (!m?.[1] || !KEY_ID_RE.test(m[1])) continue;
    const file = keyFilePath(dir, m[1]);
    if (process.platform !== 'win32' && (statSync(file).mode & 0o077) !== 0) looseFiles.push(name);
    keys[m[1]] = decodeKey(readFileSync(file, 'utf8'), m[1]);
  }
  return { keyring: new Keyring(keys, currentId), looseFiles };
}
