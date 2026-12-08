import express, { type Express } from 'express';
import helmet from 'helmet';
import type { AppConfig } from '../shared/config.js';
import { JSON_BODY_LIMIT } from '../shared/constants.js';
import type { Logger } from '../shared/logger.js';
import { strictCors } from './middleware/cors.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestContext } from './middleware/requestContext.js';
import type { TokenService } from '../shared/auth/jwt.js';
import type { Db } from '../shared/db.js';
import { requireBearer } from './middleware/auth.js';
import { authRouter } from './routes/auth.js';
import { healthRouter, type HealthChecks } from './routes/health.js';
import { AuthService } from './services/authService.js';
import { UploadService } from './services/uploadService.js';
import { recordingsRouter } from './routes/recordings.js';
import type { Keyring } from '../shared/crypto/keyring.js';
import type { JobQueue } from '../shared/queue.js';
import { getDiskUsage, type DiskUsage } from '../shared/storage/disk.js';
import { CookieSessions } from './middleware/authCookie.js';
import { Csrf } from './middleware/csrf.js';
import { adminRouter } from './routes/admin.js';
import { profileRouter } from './routes/profile.js';
import { myRecordingsRouter } from './routes/myRecordings.js';
import { viewerRouter } from './routes/viewer.js';

export interface AppDeps {
  config: AppConfig;
  logger: Logger;
  checks: HealthChecks;
  db: Db;
  tokens: TokenService;
  keyring: Keyring;
  queue: JobQueue;
  /** Injectable for tests (low-disk 507). */
  diskUsage?: (dir: string) => Promise<DiskUsage>;
}

export function createApp(deps: AppDeps): Express {
  const { config, logger } = deps;
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.set('query parser', 'simple');

  app.use(requestContext(logger));
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      strictTransportSecurity: { maxAge: 63072000, includeSubDomains: true, preload: false },
      referrerPolicy: { policy: 'no-referrer' },
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(strictCors(config.CORS_ORIGINS));
  app.use(express.json({ limit: JSON_BODY_LIMIT, strict: true, type: 'application/json' }));

  app.use(healthRouter(deps.checks));

  const requireAuth = requireBearer(deps.db, deps.tokens);
  const authService = new AuthService(
    deps.db,
    deps.tokens,
    undefined,
    config.REQUIRE_DEVICE_APPROVAL,
    config.ALLOW_SIGNUP,
  );
  app.use(authRouter(authService, requireAuth));

  const uploads = new UploadService({
    db: deps.db,
    keyring: deps.keyring,
    queue: deps.queue,
    dataDir: config.DATA_DIR,
    minFreeDiskPercent: config.MIN_FREE_DISK_PERCENT,
    retentionDays: config.RETENTION_DAYS,
    diskUsage: deps.diskUsage ?? getDiskUsage,
  });
  app.use(recordingsRouter(uploads, requireAuth));
  app.use(profileRouter(deps.db, requireAuth));
  app.use(
    myRecordingsRouter(
      { db: deps.db, keyring: deps.keyring, dataDir: config.DATA_DIR, logger },
      requireAuth,
    ),
  );

  app.use(
    viewerRouter({
      db: deps.db,
      auth: authService,
      sessions: new CookieSessions(deps.db, deps.tokens, authService),
      csrf: new Csrf(config.PUBLIC_BASE_URL),
      keyring: deps.keyring,
      dataDir: config.DATA_DIR,
      logger,
    }),
  );
  app.use(adminRouter({ db: deps.db, queue: deps.queue }, requireAuth));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
