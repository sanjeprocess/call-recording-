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

/** Authentication policy (spec-mandated; deliberately not configurable). */
export const ACCESS_TOKEN_TTL_SEC = 15 * 60;
export const REFRESH_TOKEN_TTL_DAYS = 30;
export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MINUTES = 15;
export const JWT_AUDIENCE = 'call-sync';
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;
