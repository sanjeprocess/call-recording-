/**
 * "My recordings" in the app: the signed-in user's OWN recordings, any time.
 * Owner only: even a supervisor or admin gets only their own here (they use the viewer and
 * admin API for others). Unknown ids and other people's ids get the same 404.
 */
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { canAccessRecording } from '../../shared/auth/access.js';
import { auditContext, writeAudit } from '../../shared/audit.js';
import type { Keyring } from '../../shared/crypto/keyring.js';
import type { Db } from '../../shared/db.js';
import type { Logger } from '../../shared/logger.js';
import { maskPhone } from '../../shared/logger.js';
import { Errors } from '../errors.js';
import { authOf } from '../middleware/auth.js';
import { userLimiter } from '../middleware/rateLimits.js';
import { parseRange, streamAudio } from '../services/viewerService.js';
import { handle } from '../validate.js';

const ListQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
const IdParams = z.object({ id: z.uuid().transform((s) => s.toLowerCase()) }).strict();

export function myRecordingsRouter(
  d: { db: Db; keyring: Keyring; dataDir: string; logger: Logger },
  requireAuth: RequestHandler,
): Router {
  const r = Router();
  const guard = [requireAuth, userLimiter()];

  r.get(
    '/me/recordings',
    ...guard,
    handle({ query: ListQuery }, async ({ query }, req, res) => {
      const me = authOf(req);
      const where = { agentId: me.agentId, status: { not: 'INIT' as const } };
      const [total, rows] = await Promise.all([
        d.db.recording.count({ where }),
        d.db.recording.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
      ]);
      res.json({
        page: query.page,
        pageSize: query.pageSize,
        total,
        items: rows.map((x) => ({
          id: x.id,
          direction: x.direction,
          phoneMasked: x.phoneNumber ? maskPhone(x.phoneNumber) : null,
          contactName: x.contactName,
          startTime: x.startTime?.toISOString() ?? null,
          durationSec: x.durationSec,
          mimeType: x.mimeType,
          fileSize: x.fileSize,
          uploadedAt: x.uploadedAt?.toISOString() ?? null,
          deleteAfter: x.deleteAfter?.toISOString() ?? null,
        })),
      });
    }),
  );

  r.get(
    '/me/recordings/:id/audio',
    ...guard,
    handle({ params: IdParams }, async ({ params }, req, res) => {
      const me = authOf(req);
      const rec = await d.db.recording.findUnique({
        where: { id: params.id },
        include: { agent: { select: { supervisorId: true } } },
      });
      const allowed =
        rec !== null &&
        canAccessRecording(me, {
          agentId: rec.agentId,
          ownerSupervisorId: rec.agent.supervisorId,
        }) &&
        rec.agentId === me.agentId &&
        rec.status !== 'INIT';
      if (!rec || !allowed) {
        // Expired by retention: only the owner learns that it existed.
        const gone = await d.db.deletedRecording.count({
          where: { id: params.id, agentId: me.agentId },
        });
        throw gone ? Errors.gone() : Errors.notFound();
      }
      const range = parseRange(req.get('range'), rec.fileSize);
      if (range === 'invalid') {
        res.setHeader('Content-Range', `bytes */${rec.fileSize}`);
        res.status(416).end();
        return;
      }
      if (!range || range.start === 0) {
        await writeAudit(d.db, {
          ...auditContext(req),
          actorId: me.agentId,
          action: 'RECORDING_PLAYED',
          resourceId: rec.id,
          metadata: { via: 'app' },
        });
      }
      await streamAudio(res, rec, range, d);
    }),
  );

  return r;
}
