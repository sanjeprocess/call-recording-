import { createHash, randomBytes } from 'node:crypto';

/** 256-bit opaque refresh token (base64url, 43 chars). Only its hash is stored. */
export function newRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
