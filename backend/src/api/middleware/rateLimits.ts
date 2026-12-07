import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { Errors } from '../errors.js';

// In-memory store is sufficient: exactly one api process runs on the host.
// nginx applies an additional coarse per-IP limit in front.

const WINDOW_MS = 60_000;

function limiter(limit: number, key: (req: Request) => string): RequestHandler {
  return rateLimit({
    windowMs: WINDOW_MS,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: key,
    handler: (_req, _res, next) => {
      next(Errors.tooMany());
    },
  });
}

const ip = (req: Request): string => ipKeyGenerator(req.ip ?? 'unknown');

function emailOf(req: Request): string {
  const body: unknown = req.body;
  if (typeof body === 'object' && body !== null && 'email' in body) {
    const e = body.email;
    if (typeof e === 'string') return e.trim().toLowerCase().slice(0, 254);
  }
  return '';
}

/** Login: 5/min per IP+email (spec). */
export const loginLimiter = (): RequestHandler => limiter(5, (req) => `${ip(req)}|${emailOf(req)}`);

/** Unauthenticated endpoints such as /auth/refresh: per IP. */
export const ipLimiter = (limit = 30): RequestHandler => limiter(limit, ip);

/** Authenticated endpoints: 100/min per user (spec). Place after auth. */
export const userLimiter = (): RequestHandler =>
  limiter(100, (req) => `user:${req.auth?.agentId ?? ip(req)}`);

/** Chunk uploads: 300/min per device (spec). Place after auth. */
export const uploadLimiter = (): RequestHandler =>
  limiter(300, (req) => `device:${req.auth?.deviceRowId ?? ip(req)}`);
