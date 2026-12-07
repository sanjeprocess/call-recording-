/**
 * Viewer session cookies. All use the __Host- prefix (Secure, Path=/, no Domain), are
 * HttpOnly and SameSite=Strict. See PLAN "Viewer sessions and SameSite=Strict" for why
 * /r/:id first serves a same-origin bounce.
 */
import type { Request, Response } from 'express';
import { ACCESS_TOKEN_TTL_SEC, REFRESH_TOKEN_TTL_DAYS } from '../shared/constants.js';

export const COOKIE = {
  access: '__Host-cs_at',
  refresh: '__Host-cs_rt',
  csrf: '__Host-cs_csrf',
  /** Long-lived random browser id, so one browser reuses one WEB device row. */
  device: '__Host-cs_dev',
} as const;

const DEVICE_COOKIE_DAYS = 365;

export function parseCookies(req: Request): Map<string, string> {
  const out = new Map<string, string>();
  const header = req.get('cookie');
  if (!header || header.length > 8192) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const name = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (
      /^[A-Za-z0-9_-]+$/.test(name) &&
      /^[A-Za-z0-9._~-]{1,4096}$/.test(value) &&
      !out.has(name)
    ) {
      out.set(name, value);
    }
  }
  return out;
}

function serialize(name: string, value: string, maxAgeSec: number): string {
  return `${name}=${value}; Path=/; Max-Age=${maxAgeSec}; Secure; HttpOnly; SameSite=Strict`;
}

export function setCookie(res: Response, name: string, value: string, maxAgeSec: number): void {
  res.append('Set-Cookie', serialize(name, value, maxAgeSec));
}

export function clearCookie(res: Response, name: string): void {
  res.append('Set-Cookie', serialize(name, '', 0));
}

export function setSessionCookies(
  res: Response,
  pair: { accessToken: string; refreshToken: string },
): void {
  setCookie(res, COOKIE.access, pair.accessToken, ACCESS_TOKEN_TTL_SEC);
  setCookie(res, COOKIE.refresh, pair.refreshToken, REFRESH_TOKEN_TTL_DAYS * 86_400);
}

export function clearSessionCookies(res: Response): void {
  clearCookie(res, COOKIE.access);
  clearCookie(res, COOKIE.refresh);
}

export function setDeviceCookie(res: Response, value: string): void {
  setCookie(res, COOKIE.device, value, DEVICE_COOKIE_DAYS * 86_400);
}
