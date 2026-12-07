/**
 * CSRF protection for the viewer's form POSTs (login, logout).
 *
 * Signed double submit: the __Host- cookie holds a random value R; forms carry
 * HMAC(secret, R). A POST is accepted only when the form token matches the HMAC of the
 * cookie (constant-time) AND the browser says the request is same-origin (Sec-Fetch-Site
 * or Origin). SameSite=Strict on the cookie is a third layer.
 *
 * The HMAC secret is random per api process (there is exactly one); restarting the api
 * only invalidates forms that were open at that moment.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { COOKIE, parseCookies, setCookie } from '../cookies.js';
import { Errors } from '../errors.js';

const CSRF_COOKIE_MAX_AGE = 12 * 3600;

export class Csrf {
  readonly #secret: Buffer;
  readonly #origin: string;

  constructor(publicBaseUrl: string, secret: Buffer = randomBytes(32)) {
    this.#secret = secret;
    this.#origin = new URL(publicBaseUrl).origin;
  }

  #sign(r: string): string {
    return createHmac('sha256', this.#secret).update(`csrf:${r}`).digest('base64url');
  }

  /** Token to embed in a form; sets the cookie if the browser has none. */
  token(req: Request, res: Response): string {
    let r = parseCookies(req).get(COOKIE.csrf);
    if (!r || !/^[A-Za-z0-9_-]{43}$/.test(r)) {
      r = randomBytes(32).toString('base64url');
      setCookie(res, COOKIE.csrf, r, CSRF_COOKIE_MAX_AGE);
    }
    return this.#sign(r);
  }

  /** Throws 403 unless the request is same-origin and the token matches the cookie. */
  verify(req: Request, formToken: unknown): void {
    // Browsers send at least one of these on a form POST; both must say "same origin".
    const site = req.get('sec-fetch-site');
    const origin = req.get('origin');
    if (site !== undefined && site !== 'same-origin') throw Errors.forbidden();
    if (origin !== undefined && origin !== this.#origin) throw Errors.forbidden();

    const r = parseCookies(req).get(COOKIE.csrf);
    if (!r || typeof formToken !== 'string') throw Errors.forbidden();
    const expected = Buffer.from(this.#sign(r));
    const got = Buffer.from(formToken);
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) throw Errors.forbidden();
  }
}
