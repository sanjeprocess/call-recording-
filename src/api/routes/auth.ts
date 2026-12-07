import { Router } from 'express';
import { z } from 'zod';
import { auditContext } from '../../shared/audit.js';
import { PASSWORD_MAX_LENGTH } from '../../shared/constants.js';
import { authOf } from '../middleware/auth.js';
import { ipLimiter, loginLimiter, userLimiter } from '../middleware/rateLimits.js';
import type { AuthService } from '../services/authService.js';
import { handle } from '../validate.js';
import type { RequestHandler } from 'express';

export const DeviceIdSchema = z
  .string()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

export const LoginBody = z
  .object({
    email: z.email().max(254),
    password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
    deviceId: DeviceIdSchema,
    deviceModel: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[\p{L}\p{N} ._()/+-]+$/u),
  })
  .strict();

const RefreshBody = z.object({ refreshToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();

export function authRouter(auth: AuthService, requireAuth: RequestHandler): Router {
  const r = Router();

  r.post(
    '/auth/login',
    loginLimiter(),
    handle({ body: LoginBody }, async ({ body }, req, res) => {
      const result = await auth.login(body, auditContext(req), 'MOBILE');
      res.json(result);
    }),
  );

  /**
   * API login for SUPERVISOR/ADMIN tools (Postman, scripts): a kind=WEB device, active at
   * once (still revocable and audited). AGENT accounts are refused.
   */
  r.post(
    '/auth/web/login',
    loginLimiter(),
    handle({ body: LoginBody }, async ({ body }, req, res) => {
      res.json(await auth.login(body, auditContext(req), 'WEB'));
    }),
  );

  r.post(
    '/auth/refresh',
    ipLimiter(30),
    handle({ body: RefreshBody }, async ({ body }, req, res) => {
      res.json(await auth.refresh(body.refreshToken, auditContext(req)));
    }),
  );

  r.post(
    '/auth/logout',
    requireAuth,
    userLimiter(),
    handle({}, async (_in, req, res) => {
      const a = authOf(req);
      await auth.logout(a.agentId, a.familyId, auditContext(req));
      res.status(204).end();
    }),
  );

  /** Lets the app poll its own status; a revoked device gets DEVICE_REVOKED + wipe. */
  r.get(
    '/auth/me',
    requireAuth,
    userLimiter(),
    handle({}, (_in, req, res) => {
      const a = authOf(req);
      res.json({
        agentId: a.agentId,
        role: a.role,
        deviceId: a.deviceRowId,
        deviceStatus: 'ACTIVE',
      });
    }),
  );

  return r;
}
