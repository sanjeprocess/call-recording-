/**
 * Admin JSON API (bearer token of an ADMIN; get one with POST /auth/web/login).
 * Every query/param is validated with zod .strict(); lists are paginated.
 */
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { canAccessRecording } from '../../shared/auth/access.js';
import { auditContext, writeAudit } from '../../shared/audit.js';
import type { Db } from '../../shared/db.js';
import { maskPhone } from '../../shared/logger.js';
import type { JobQueue } from '../../shared/queue.js';
import { Errors } from '../errors.js';
import { authOf, requireRole } from '../middleware/auth.js';
import { userLimiter } from '../middleware/rateLimits.js';
import { handle } from '../validate.js';

const Id = z.uuid().transform((s) => s.toLowerCase());
const IdParams = z.object({ id: Id }).strict();
const Page = {
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
};
const DeviceQuery = z
  .object({
    status: z.enum(['PENDING_APPROVAL', 'ACTIVE', 'REVOKED']).optional(),
    kind: z.enum(['MOBILE', 'WEB']).optional(),
    ...Page,
  })
  .strict();
const RecordingQuery = z
  .object({
    status: z.enum(['INIT', 'UPLOADED', 'SENT_TO_WH24', 'DONE', 'WH24_FAILED']).optional(),
    agentId: Id.optional(),
    ...Page,
  })
  .strict();

export function adminRouter(
  d: { db: Db; queue: JobQueue; now?: () => Date },
  requireAuth: RequestHandler,
): Router {
  const r = Router();
  const now = d.now ?? (() => new Date());
  const guard = [requireAuth, requireRole('ADMIN'), userLimiter()];

  r.get(
    '/admin/devices',
    ...guard,
    handle({ query: DeviceQuery }, async ({ query }, _req, res) => {
      const where: Prisma.DeviceWhereInput = {
        ...(query.status ? { status: query.status } : {}),
        ...(query.kind ? { kind: query.kind } : {}),
      };
      const [total, rows] = await Promise.all([
        d.db.device.count({ where }),
        d.db.device.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          include: { agent: { select: { id: true, email: true, displayName: true, role: true } } },
        }),
      ]);
      res.json({
        page: query.page,
        pageSize: query.pageSize,
        total,
        items: rows.map((x) => ({
          id: x.id,
          deviceId: x.deviceId,
          model: x.model,
          kind: x.kind,
          status: x.status,
          agent: x.agent,
          createdAt: x.createdAt.toISOString(),
          lastSeenAt: x.lastSeenAt?.toISOString() ?? null,
          approvedAt: x.approvedAt?.toISOString() ?? null,
          revokedAt: x.revokedAt?.toISOString() ?? null,
        })),
      });
    }),
  );

  r.post(
    '/admin/devices/:id/approve',
    ...guard,
    handle({ params: IdParams }, async ({ params }, req, res) => {
      const admin = authOf(req);
      const { count } = await d.db.device.updateMany({
        where: { id: params.id, status: 'PENDING_APPROVAL' },
        data: { status: 'ACTIVE', approvedById: admin.agentId, approvedAt: now() },
      });
      if (count !== 1) {
        const exists = await d.db.device.count({ where: { id: params.id } });
        throw exists ? Errors.conflict('Device is not pending approval') : Errors.notFound();
      }
      await writeAudit(d.db, {
        ...auditContext(req),
        actorId: admin.agentId,
        action: 'DEVICE_APPROVED',
        resourceId: params.id,
      });
      res.json({ id: params.id, status: 'ACTIVE' });
    }),
  );

  r.post(
    '/admin/devices/:id/revoke',
    ...guard,
    handle({ params: IdParams }, async ({ params }, req, res) => {
      const admin = authOf(req);
      const t = now();
      await d.db.$transaction(async (tx) => {
        const { count } = await tx.device.updateMany({
          where: { id: params.id, status: { not: 'REVOKED' } },
          data: { status: 'REVOKED', revokedAt: t },
        });
        if (count !== 1) {
          const exists = await tx.device.count({ where: { id: params.id } });
          throw exists ? Errors.conflict('Device is already revoked') : Errors.notFound();
        }
        // Kill every session family on the device; access tokens fail on their next request.
        await tx.refreshToken.updateMany({
          where: { deviceId: params.id, revokedAt: null },
          data: { revokedAt: t },
        });
        await writeAudit(tx, {
          ...auditContext(req),
          actorId: admin.agentId,
          action: 'DEVICE_REVOKED',
          resourceId: params.id,
        });
      });
      res.json({ id: params.id, status: 'REVOKED' });
    }),
  );

  r.get(
    '/admin/recordings',
    ...guard,
    handle({ query: RecordingQuery }, async ({ query }, _req, res) => {
      const where: Prisma.RecordingWhereInput = {
        ...(query.status ? { status: query.status } : {}),
        ...(query.agentId ? { agentId: query.agentId } : {}),
      };
      const [total, rows] = await Promise.all([
        d.db.recording.count({ where }),
        d.db.recording.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          include: { agent: { select: { id: true, email: true, displayName: true } } },
        }),
      ]);
      res.json({
        page: query.page,
        pageSize: query.pageSize,
        total,
        items: rows.map((x) => ({
          id: x.id,
          agent: x.agent,
          status: x.status,
          mimeType: x.mimeType,
          fileSize: x.fileSize,
          direction: x.direction,
          phoneMasked: x.phoneNumber ? maskPhone(x.phoneNumber) : null,
          durationSec: x.durationSec,
          startTime: x.startTime?.toISOString() ?? null,
          createdAt: x.createdAt.toISOString(),
          uploadedAt: x.uploadedAt?.toISOString() ?? null,
          deleteAfter: x.deleteAfter?.toISOString() ?? null,
          wh24CardId: x.wh24CardId,
          retryCount: x.retryCount,
          lastError: x.lastError,
        })),
      });
    }),
  );

  r.post(
    '/admin/recordings/:id/retry',
    ...guard,
    handle({ params: IdParams }, async ({ params }, req, res) => {
      const admin = authOf(req);
      const rec = await d.db.recording.findUnique({
        where: { id: params.id },
        include: { agent: { select: { supervisorId: true } } },
      });
      if (
        !rec ||
        !canAccessRecording(admin, {
          agentId: rec.agentId,
          ownerSupervisorId: rec.agent.supervisorId,
        })
      ) {
        throw Errors.notFound();
      }
      if (rec.status !== 'WH24_FAILED')
        throw Errors.conflict('Only failed deliveries can be retried');
      await d.db.$transaction(async (tx) => {
        const { count } = await tx.recording.updateMany({
          where: { id: rec.id, status: 'WH24_FAILED' },
          data: { status: 'UPLOADED', retryCount: 0, lastError: null },
        });
        if (count !== 1) throw Errors.conflict('Only failed deliveries can be retried');
        await d.queue.enqueueWh24Send(tx, rec.id, `${rec.id}:admin:${now().getTime()}`);
        await writeAudit(tx, {
          ...auditContext(req),
          actorId: admin.agentId,
          action: 'RECORDING_RETRY',
          resourceId: rec.id,
        });
      });
      res.json({ id: rec.id, status: 'UPLOADED' });
    }),
  );

  return r;
}
