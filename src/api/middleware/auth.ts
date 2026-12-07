import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { DeviceKind, Role } from '../../generated/prisma/enums.js';
import type { TokenService } from '../../shared/auth/jwt.js';
import type { Db } from '../../shared/db.js';
import { Errors } from '../errors.js';

export interface AuthContext {
  agentId: string;
  role: Role;
  supervisorId: string | null;
  deviceRowId: string;
  deviceKind: DeviceKind;
  familyId: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext;
  }
}

const LAST_SEEN_THROTTLE_MS = 5 * 60_000;

/**
 * Validates the bearer access token, then re-checks live state on EVERY request,
 * so revocation is immediate (no caching):
 *   - device exists, belongs to the token subject, and is ACTIVE
 *   - agent is active (role is read fresh from the DB, not from the token)
 *   - the session family still has a live refresh token (logout / reuse revokes it)
 */
export function verifySession(db: Db) {
  return async (
    claims: { agentId: string; deviceRowId: string; familyId: string },
    req: Request,
  ): Promise<AuthContext> => {
    const device = await db.device.findUnique({
      where: { id: claims.deviceRowId },
      select: {
        id: true,
        agentId: true,
        status: true,
        kind: true,
        lastSeenAt: true,
        agent: { select: { role: true, isActive: true, supervisorId: true } },
      },
    });
    if (!device || device.agentId !== claims.agentId) throw Errors.unauthorized();
    if (device.status === 'REVOKED') throw Errors.deviceRevoked();
    if (device.status !== 'ACTIVE') throw Errors.deviceNotActive();
    if (!device.agent.isActive) throw Errors.unauthorized();

    const live = await db.refreshToken.findFirst({
      where: {
        familyId: claims.familyId,
        deviceId: device.id,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    if (!live) throw Errors.unauthorized();

    const now = Date.now();
    if (!device.lastSeenAt || now - device.lastSeenAt.getTime() > LAST_SEEN_THROTTLE_MS) {
      db.device
        .update({ where: { id: device.id }, data: { lastSeenAt: new Date(now) } })
        .catch((err: unknown) => {
          req.log.warn({ err }, 'lastSeenAt update failed');
        });
    }

    return {
      agentId: device.agentId,
      role: device.agent.role,
      supervisorId: device.agent.supervisorId,
      deviceRowId: device.id,
      deviceKind: device.kind,
      familyId: claims.familyId,
    };
  };
}

export function requireBearer(db: Db, tokens: TokenService): RequestHandler {
  const verify = verifySession(db);
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.get('authorization') ?? '';
    const match = /^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(header);
    const claims = match?.[1] ? tokens.verifyAccess(match[1]) : null;
    if (!claims) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      next(Errors.unauthorized());
      return;
    }
    verify(claims, req).then(
      (auth) => {
        req.auth = auth;
        next();
      },
      (err: unknown) => {
        next(err);
      },
    );
  };
}

export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) {
      next(Errors.unauthorized());
      return;
    }
    next(roles.includes(req.auth.role) ? undefined : Errors.forbidden());
  };
}

/** For handlers placed behind requireBearer/requireCookie. */
export function authOf(req: Request): AuthContext {
  if (!req.auth) throw Errors.unauthorized();
  return req.auth;
}
