import { createApp } from './app.js';
import { loadConfig } from '../shared/config.js';
import { createDb } from '../shared/db.js';
import { createLogger } from '../shared/logger.js';
import { TokenService, loadPrivateKey } from '../shared/auth/jwt.js';
import { assertDirWritable } from '../shared/storage/disk.js';

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL, name: 'api' });
const db = createDb(config.DATABASE_URL);
const tokens = new TokenService(
  loadPrivateKey(config.JWT_PRIVATE_KEY_FILE),
  config.PUBLIC_BASE_URL,
);

const app = createApp({
  config,
  logger,
  db,
  tokens,
  checks: {
    db: async () => {
      await db.$queryRaw`SELECT 1`;
    },
    storage: () => assertDirWritable(config.DATA_DIR),
  },
});

const server = app.listen(config.PORT, '0.0.0.0', () => {
  logger.info({ port: config.PORT }, 'api listening');
});
server.headersTimeout = 15_000;
server.requestTimeout = 120_000;
server.keepAliveTimeout = 65_000;

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  setTimeout(() => process.exit(1), 10_000).unref();
  server.close(() => {
    void db.$disconnect().finally(() => process.exit(0));
  });
}
process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  shutdown('SIGINT');
});
process.on('unhandledRejection', (err) => {
  logger.fatal({ err }, 'unhandledRejection');
  process.exit(1);
});
