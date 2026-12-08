/**
 * The signed-in user's own profile: name, phone numbers and photo.
 * Only ever the caller's own row (no :id), so no RBAC lookup is needed.
 */
import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { auditContext, writeAudit } from '../../shared/audit.js';
import type { Db } from '../../shared/db.js';
import { Errors } from '../errors.js';
import { authOf } from '../middleware/auth.js';
import { userLimiter } from '../middleware/rateLimits.js';
import { handle } from '../validate.js';
import { DisplayName, PhoneNumbers } from './auth.js';

/** The app resizes photos to 256 px before upload; this is a generous cap. */
export const MAX_AVATAR_BYTES = 300 * 1024;

const ProfilePatch = z
  .object({ name: DisplayName.optional(), phoneNumbers: PhoneNumbers.optional() })
  .strict()
  .refine((p) => p.name !== undefined || p.phoneNumbers !== undefined, 'nothing to update');

/** Accept only real PNG/JPEG data (checked by signature, not by the client's header). */
function imageType(b: Buffer): 'image/png' | 'image/jpeg' | null {
  if (
    b.length > 8 &&
    b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return null;
}

const AvatarBody = z.custom<Buffer>((v) => Buffer.isBuffer(v) && v.length > 0);

export function profileRouter(db: Db, requireAuth: RequestHandler): Router {
  const r = Router();
  const guard = [requireAuth, userLimiter()];

  const view = async (agentId: string) => {
    const a = await db.agent.findUniqueOrThrow({
      where: { id: agentId },
      select: {
        id: true,
        email: true,
        displayName: true,
        role: true,
        phoneNumbers: true,
        avatarMime: true,
      },
    });
    return {
      id: a.id,
      email: a.email,
      name: a.displayName,
      role: a.role,
      phoneNumbers: a.phoneNumbers,
      hasAvatar: a.avatarMime !== null,
    };
  };

  r.get(
    '/me/profile',
    ...guard,
    handle({}, async (_in, req, res) => {
      res.json(await view(authOf(req).agentId));
    }),
  );

  r.patch(
    '/me/profile',
    ...guard,
    handle({ body: ProfilePatch }, async ({ body }, req, res) => {
      const me = authOf(req);
      await db.agent.update({
        where: { id: me.agentId },
        data: {
          ...(body.name !== undefined ? { displayName: body.name } : {}),
          ...(body.phoneNumbers !== undefined ? { phoneNumbers: body.phoneNumbers } : {}),
        },
      });
      await writeAudit(db, {
        ...auditContext(req),
        actorId: me.agentId,
        action: 'PROFILE_UPDATED',
        resourceId: me.agentId,
        metadata: { name: body.name !== undefined, phoneNumbers: body.phoneNumbers !== undefined },
      });
      res.json(await view(me.agentId));
    }),
  );

  r.put(
    '/me/avatar',
    ...guard,
    express.raw({ type: ['image/png', 'image/jpeg'], limit: MAX_AVATAR_BYTES }),
    handle({ body: AvatarBody }, async ({ body }, req, res) => {
      const type = imageType(body);
      if (!type) throw Errors.unsupportedMediaType();
      const me = authOf(req);
      await db.agent.update({
        where: { id: me.agentId },
        data: { avatar: new Uint8Array(body), avatarMime: type },
      });
      await writeAudit(db, {
        ...auditContext(req),
        actorId: me.agentId,
        action: 'PROFILE_UPDATED',
        resourceId: me.agentId,
        metadata: { avatar: true },
      });
      res.status(204).end();
    }),
  );

  r.get(
    '/me/avatar',
    ...guard,
    handle({}, async (_in, req, res) => {
      const a = await db.agent.findUniqueOrThrow({
        where: { id: authOf(req).agentId },
        select: { avatar: true, avatarMime: true },
      });
      if (!a.avatar || !a.avatarMime) throw Errors.notFound();
      res.setHeader('Content-Type', a.avatarMime);
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.send(Buffer.from(a.avatar));
    }),
  );

  return r;
}
