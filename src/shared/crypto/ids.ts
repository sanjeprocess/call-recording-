/** Strict UUID handling shared by crypto (AAD binding) and storage (path building). */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Master key ids: lowercase letters, digits and dashes; used in file names and AAD. */
export const KEY_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** Validate and normalise a UUID (lowercase). Throws on anything else. */
export function normalizeUuid(value: unknown): string {
  if (!isUuid(value)) throw new TypeError('invalid uuid');
  return value.toLowerCase();
}

/** The 16 raw bytes of a UUID. */
export function uuidBytes(value: string): Buffer {
  return Buffer.from(normalizeUuid(value).replace(/-/g, ''), 'hex');
}

export function assertKeyId(keyId: string): string {
  if (!KEY_ID_RE.test(keyId)) throw new TypeError('invalid key id');
  return keyId;
}
