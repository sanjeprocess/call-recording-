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

export interface AppDeps {
  config: AppConfig;
  logger: Logger;
  checks: HealthChecks;
  db: Db;
  tokens: TokenService;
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
  const authService = new AuthService(deps.db, deps.tokens);
  app.use(authRouter(authService, requireAuth));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
