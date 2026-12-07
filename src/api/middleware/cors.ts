import type { RequestHandler } from 'express';

/**
 * Strict allow-list CORS. Requests from other origins get no CORS headers
 * (so browsers block them) and preflights are refused with 403.
 */
export function strictCors(allowed: readonly string[]): RequestHandler {
  const set = new Set(allowed);
  return (req, res, next) => {
    const origin = req.get('origin');
    if (!origin) {
      next();
      return;
    }
    res.vary('Origin');
    const ok = set.has(origin);
    if (ok) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    if (req.method === 'OPTIONS') {
      if (!ok) {
        res.status(403).end();
        return;
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization,Content-Type,X-Chunk-SHA256,X-CSRF-Token',
      );
      res.setHeader('Access-Control-Max-Age', '600');
      res.status(204).end();
      return;
    }
    next();
  };
}
