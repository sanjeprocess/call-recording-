import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { auditContext } from '../../shared/audit.js';
import { ALLOWED_MIME_TYPES, MAX_FILE_SIZE, MAX_TOTAL_CHUNKS } from '../../shared/constants.js';
import { Errors } from '../errors.js';
import { authOf } from '../middleware/auth.js';
import { uploadLimiter, userLimiter } from '../middleware/rateLimits.js';
import { discardBody, type UploadService } from '../services/uploadService.js';
import { handle } from '../validate.js';

const RecordingId = z.uuid().transform((s) => s.toLowerCase());
const Sha256Hex = z
  .string()
  .regex(/^[0-9a-fA-F]{64}$/)
  .transform((s) => s.toLowerCase());
const NoControlChars = /^[^\p{Cc}\p{Cf}]+$/u;

export const InitBody = z
  .object({
    recordingId: RecordingId,
    mimeType: z.enum(ALLOWED_MIME_TYPES),
    fileSize: z.number().int().min(1).max(MAX_FILE_SIZE),
    totalChunks: z.number().int().min(1).max(MAX_TOTAL_CHUNKS),
    sha256: Sha256Hex,
    phoneNumber: z
      .string()
      .regex(/^\+?[0-9]{3,20}$/)
      .optional(),
    direction: z.enum(['INCOMING', 'OUTGOING']).optional(),
    startTime: z.iso
      .datetime({ offset: true })
      .transform((s) => new Date(s))
      .optional(),
    durationSec: z.number().int().min(0).max(86_400).optional(),
    contactName: z.string().trim().min(1).max(100).regex(NoControlChars).optional(),
    consentNotified: z.boolean().optional(),
  })
  .strict();

const IdParams = z.object({ id: RecordingId }).strict();
const ChunkParams = z
  .object({
    id: RecordingId,
    index: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,2})$/)
      .transform(Number)
      .pipe(
        z
          .number()
          .int()
          .min(0)
          .max(MAX_TOTAL_CHUNKS - 1),
      ),
  })
  .strict();

/** Uploads come only from approved MOBILE devices (never from web viewer sessions). */
const requireMobile: RequestHandler = (req, _res, next) => {
  next(authOf(req).deviceKind === 'MOBILE' ? undefined : Errors.forbidden());
};

export function recordingsRouter(uploads: UploadService, requireAuth: RequestHandler): Router {
  const r = Router();

  r.post(
    '/recordings/init',
    requireAuth,
    userLimiter(),
    requireMobile,
    handle({ body: InitBody }, async ({ body }, req, res) => {
      const [created, state] = await uploads.init(body, authOf(req));
      res.status(created ? 201 : 200).json(state);
    }),
  );

  r.put(
    '/recordings/:id/chunks/:index',
    requireAuth,
    uploadLimiter(),
    requireMobile,
    handle({ params: ChunkParams }, async ({ params }, req, res) => {
      try {
        const type = (req.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
        if (type !== 'application/octet-stream') throw Errors.unsupportedMediaType();
        const sha = Sha256Hex.safeParse(req.get('x-chunk-sha256'));
        if (!sha.success) throw Errors.validation(['headers.x-chunk-sha256']);
        const lenHeader = req.get('content-length');
        const contentLength =
          lenHeader && /^[0-9]{1,10}$/.test(lenHeader) ? Number(lenHeader) : null;
        const result = await uploads.putChunk(
          params.id,
          params.index,
          req,
          { sha256: sha.data, contentLength },
          authOf(req),
        );
        res.status(result.stored ? 201 : 200).json(result);
      } catch (err) {
        await discardBody(req);
        throw err;
      }
    }),
  );

  r.get(
    '/recordings/:id/chunks',
    requireAuth,
    userLimiter(),
    handle({ params: IdParams }, async ({ params }, req, res) => {
      res.json(await uploads.chunks(params.id, authOf(req)));
    }),
  );

  r.get(
    '/recordings/:id/status',
    requireAuth,
    userLimiter(),
    handle({ params: IdParams }, async ({ params }, req, res) => {
      res.json(await uploads.status(params.id, authOf(req)));
    }),
  );

  r.post(
    '/recordings/:id/complete',
    requireAuth,
    userLimiter(),
    requireMobile,
    handle({ params: IdParams }, async ({ params }, req, res) => {
      res.json(await uploads.complete(params.id, authOf(req), auditContext(req)));
    }),
  );

  r.post(
    '/recordings/:id/abort',
    requireAuth,
    userLimiter(),
    requireMobile,
    handle({ params: IdParams }, async ({ params }, req, res) => {
      await uploads.abort(params.id, authOf(req), auditContext(req));
      res.status(204).end();
    }),
  );

  return r;
}
