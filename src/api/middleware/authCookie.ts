/**
 * Viewer (browser) sessions: the same RS256 access token and rotating refresh token as
 * the mobile app, carried in __Host- cookies, bound to a kind=WEB device row.
 *
 * Every request re-checks the live session (verifySession). When the access token has
 * expired, the refresh token is rotated transparently. Concurrent requests presenting
 * the same refresh token (page + audio) share one rotation, so they don't look like
 * token reuse.
 */
import type { Request, Response } from 'express';
import { auditContext } from '../../shared/audit.js';
import type { TokenService } from '../../shared/auth/jwt.js';
import type { Db } from '../../shared/db.js';
import { COOKIE, clearSessionCookies, parseCookies, setSessionCookies } from '../cookies.js';
import type { AuthService, TokenPair } from '../services/authService.js';
import { verifySession, type AuthContext } from './auth.js';

const SHARE_ROTATION_MS = 10_000;

export class CookieSessions {
  readonly #verify: ReturnType<typeof verifySession>;
  readonly #inflight = new Map<string, Promise<TokenPair>>();

  constructor(
    db: Db,
    private readonly tokens: TokenService,
    private readonly auth: AuthService,
  ) {
    this.#verify = verifySession(db);
  }

  async #fromAccess(token: string, req: Request): Promise<AuthContext | null> {
    const claims = this.tokens.verifyAccess(token);
    if (!claims) return null;
    try {
      const ctx = await this.#verify(claims, req);
      return ctx.deviceKind === 'WEB' ? ctx : null;
    } catch {
      return null;
    }
  }

  /** The signed-in viewer, or null. May set refreshed cookies on `res`. */
  async get(req: Request, res: Response): Promise<AuthContext | null> {
    const cookies = parseCookies(req);
    const at = cookies.get(COOKIE.access);
    if (at) {
      const ctx = await this.#fromAccess(at, req);
      if (ctx) return ctx;
    }
    const rt = cookies.get(COOKIE.refresh);
    if (!rt || !/^[A-Za-z0-9_-]{43}$/.test(rt)) return null;
    try {
      let rotation = this.#inflight.get(rt);
      if (!rotation) {
        rotation = this.auth.refresh(rt, auditContext(req));
        this.#inflight.set(rt, rotation);
        const forget = (): void => {
          setTimeout(() => this.#inflight.delete(rt), SHARE_ROTATION_MS).unref();
        };
        rotation.then(forget, forget);
      }
      const pair = await rotation;
      const ctx = await this.#fromAccess(pair.accessToken, req);
      if (!ctx) throw new Error('refreshed session is not a web session');
      setSessionCookies(res, pair);
      return ctx;
    } catch {
      clearSessionCookies(res);
      return null;
    }
  }
}
