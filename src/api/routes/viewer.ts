/**
 * Browser viewer: /viewer/login, /viewer/logout, /viewer, /r/:id and /r/:id/audio.
 * SUPERVISOR and ADMIN only (AuthService refuses web logins for AGENTs).
 */
import { randomUUID } from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { auditContext, writeAudit } from '../../shared/audit.js';
import { isUuid } from '../../shared/crypto/ids.js';
import type { Keyring } from '../../shared/crypto/keyring.js';
import type { Db } from '../../shared/db.js';
import { maskPhone, type Logger } from '../../shared/logger.js';
import {
  COOKIE,
  clearCookie,
  clearSessionCookies,
  parseCookies,
  setDeviceCookie,
  setSessionCookies,
} from '../cookies.js';
import { AppError, Errors } from '../errors.js';
import type { CookieSessions } from '../middleware/authCookie.js';
import type { Csrf } from '../middleware/csrf.js';
import { loginLimiter, userLimiter } from '../middleware/rateLimits.js';
import type { AuthService } from '../services/authService.js';
import { parseRange, resolveForViewer, streamAudio } from '../services/viewerService.js';
import { handle } from '../validate.js';
import {
  bouncePage,
  homePage,
  loginPage,
  messagePage,
  playerPage,
  sendPage,
} from '../views/html.js';

export interface ViewerDeps {
  db: Db;
  auth: AuthService;
  sessions: CookieSessions;
  csrf: Csrf;
  keyring: Keyring;
  dataDir: string;
  logger: Logger;
}

const DEVICE_ID_RE = /^web-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NEXT_RE =
  /^\/r\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Only internal, known-shape redirect targets (no open redirects). */
function safeNext(next: string | undefined): string {
  return next && NEXT_RE.test(next) ? next : '/viewer';
}

const formParser = express.urlencoded({ extended: false, limit: '4kb', parameterLimit: 10 });

const LoginForm = z
  .object({
    email: z.string().trim().max(254),
    password: z.string().max(256),
    csrf: z.string().max(128),
    next: z.string().max(128).optional(),
  })
  .strict();
const LogoutForm = z.object({ csrf: z.string().max(128) }).strict();
const NextQuery = z.object({ next: z.string().max(128).optional() }).strict();
const ViewParams = z.object({ id: z.string().max(128) }).strict();
const ViewQuery = z.object({ b: z.literal('1').optional() }).strict();

const LOGIN_FAILED = 'Email or password is incorrect, or this account cannot use the viewer.';

export function viewerRouter(d: ViewerDeps): Router {
  const r = Router();
  const audioLimiter = userLimiter();

  r.get(
    '/viewer/login',
    handle({ query: NextQuery }, async ({ query }, req, res) => {
      const next = safeNext(query.next);
      if (await d.sessions.get(req, res)) {
        res.redirect(303, next);
        return;
      }
      sendPage(res, loginPage({ csrf: d.csrf.token(req, res), next }));
    }),
  );

  r.post(
    '/viewer/login',
    formParser,
    loginLimiter(),
    handle({ body: LoginForm }, async ({ body }, req, res) => {
      d.csrf.verify(req, body.csrf);
      const next = safeNext(body.next);
      const known = parseCookies(req).get(COOKIE.device);
      const deviceId = known && DEVICE_ID_RE.test(known) ? known : `web-${randomUUID()}`;
      try {
        const result = await d.auth.login(
          { email: body.email, password: body.password, deviceId, deviceModel: 'Web browser' },
          auditContext(req),
          'WEB',
        );
        setDeviceCookie(res, deviceId);
        setSessionCookies(res, result);
        res.redirect(303, next);
      } catch (err) {
        if (!(err instanceof AppError) || ![401, 403].includes(err.status)) throw err;
        // A revoked browser gets a fresh device id on its next attempt.
        if (err.code === 'DEVICE_REVOKED') clearCookie(res, COOKIE.device);
        // One message for wrong password, unknown user, lockout and AGENT accounts.
        sendPage(res, loginPage({ csrf: d.csrf.token(req, res), next, error: LOGIN_FAILED }));
      }
    }),
  );

  r.post(
    '/viewer/logout',
    formParser,
    handle({ body: LogoutForm }, async ({ body }, req, res) => {
      d.csrf.verify(req, body.csrf);
      const s = await d.sessions.get(req, res);
      if (s) await d.auth.logout(s.agentId, s.familyId, auditContext(req));
      clearSessionCookies(res);
      res.redirect(303, '/viewer/login');
    }),
  );

  r.get(
    '/viewer',
    handle({}, async (_in, req, res) => {
      const s = await d.sessions.get(req, res);
      if (!s) {
        res.redirect(303, '/viewer/login');
        return;
      }
      const me = await d.db.agent.findUnique({ where: { id: s.agentId } });
      sendPage(res, homePage(d.csrf.token(req, res), me?.displayName ?? ''));
    }),
  );

  r.get(
    '/r/:id',
    handle({ params: ViewParams, query: ViewQuery }, async ({ params, query }, req, res) => {
      const cookies = parseCookies(req);
      const hasSession = cookies.has(COOKIE.access) || cookies.has(COOKIE.refresh);
      // Cross-site arrival (e.g. from WorkHub24): Strict cookies were not sent. Re-request
      // from this origin once so they are.
      if (!hasSession && query.b !== '1') {
        sendPage(res, bouncePage(`/r/${encodeURIComponent(params.id)}?b=1`));
        return;
      }
      const s = await d.sessions.get(req, res);
      const csrf = d.csrf.token(req, res);
      if (!s) {
        // Same login page for every id, so existence can't be probed before login.
        const next = isUuid(params.id) ? `/r/${params.id.toLowerCase()}` : '/viewer';
        sendPage(res, loginPage({ csrf, next }));
        return;
      }
      const found = await resolveForViewer(d.db, params.id, s);
      if (found.kind !== 'ok') {
        sendPage(res, messagePage(found.kind === 'gone' ? 410 : 404, true, csrf));
        return;
      }
      const { rec } = found;
      await writeAudit(d.db, {
        ...auditContext(req),
        actorId: s.agentId,
        action: 'RECORDING_VIEWED',
        resourceId: rec.id,
      });
      const me = await d.db.agent.findUnique({ where: { id: s.agentId } });
      sendPage(
        res,
        playerPage(
          {
            id: rec.id,
            agentName: rec.agent.displayName,
            direction: rec.direction,
            phoneMasked: rec.phoneNumber ? maskPhone(rec.phoneNumber) : null,
            contactName: rec.contactName,
            startTime: rec.startTime?.toISOString().replace('T', ' ').slice(0, 16) ?? null,
            durationSec: rec.durationSec,
          },
          csrf,
          me?.displayName ?? '',
        ),
      );
    }),
  );

  r.get(
    '/r/:id/audio',
    handle({ params: ViewParams }, async ({ params }, req, res) => {
      const s = await d.sessions.get(req, res);
      if (!s) throw Errors.notFound();
      req.auth = s;
      await new Promise<void>((resolve, reject) => {
        // Per-user limit applies once the user is known.
        audioLimiter(req, res, (err?: unknown) => {
          if (err) reject(err instanceof Error ? err : Errors.tooMany());
          else resolve();
        });
      });
      const found = await resolveForViewer(d.db, params.id, s);
      if (found.kind === 'gone') throw Errors.gone();
      if (found.kind !== 'ok') throw Errors.notFound();
      const { rec } = found;
      const range = parseRange(req.get('range'), rec.fileSize);
      if (range === 'invalid') {
        res.setHeader('Content-Range', `bytes */${rec.fileSize}`);
        res.status(416).end();
        return;
      }
      if (!range || range.start === 0) {
        await writeAudit(d.db, {
          ...auditContext(req),
          actorId: s.agentId,
          action: 'RECORDING_PLAYED',
          resourceId: rec.id,
        });
      }
      await streamAudio(res, rec, range, d);
    }),
  );

  return r;
}
