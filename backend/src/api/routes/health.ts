import { Router } from 'express';
import { handle } from '../validate.js';

export interface HealthChecks {
  db: () => Promise<void>;
  storage: () => Promise<void>;
}

const CHECK_TIMEOUT_MS = 3000;

async function run(fn: () => Promise<void>): Promise<'ok' | 'fail'> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('timeout'));
        }, CHECK_TIMEOUT_MS);
      }),
    ]);
    return 'ok';
  } catch {
    return 'fail';
  } finally {
    clearTimeout(timer);
  }
}

export function healthRouter(checks: HealthChecks): Router {
  const r = Router();

  // Public liveness: minimal, reveals nothing.
  r.get(
    '/health',
    handle({}, (_in, _req, res) => {
      res.json({ status: 'ok' });
    }),
  );

  // Internal readiness (nginx returns 404 for this path from outside).
  r.get(
    '/health/ready',
    handle({}, async (_in, _req, res) => {
      const [db, storage] = await Promise.all([run(checks.db), run(checks.storage)]);
      const ready = db === 'ok' && storage === 'ok';
      res
        .status(ready ? 200 : 503)
        .json({ status: ready ? 'ready' : 'not_ready', checks: { db, storage } });
    }),
  );

  return r;
}
