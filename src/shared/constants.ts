/** Single source of truth for upload sizing. 5 MiB, used everywhere. */
export const MIB = 1024 * 1024;
export const CHUNK_SIZE = 5 * MIB;
export const MAX_FILE_SIZE = 200 * MIB;
export const MAX_TOTAL_CHUNKS = Math.ceil(MAX_FILE_SIZE / CHUNK_SIZE); // 40
export const JSON_BODY_LIMIT = '100kb';

export const ALLOWED_MIME_TYPES = [
  'audio/mp4',
  'audio/m4a',
  'audio/amr',
  'audio/mpeg',
  'audio/aac',
  'audio/ogg',
] as const;
export type AllowedMimeType = (typeof ALLOWED_MIME_TYPES)[number];
