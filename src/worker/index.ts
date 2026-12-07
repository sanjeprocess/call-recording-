import { writeFile } from 'node:fs/promises';
import { loadConfig } from '../shared/config.js';
import { createDb } from '../shared/db.js';
import { createLogger } from '../shared/logger.js';

/** Heartbeat file checked by the container healthcheck (in the /tmp tmpfs). */
export const HEARTBEAT_FILE = '/tmp/worker-heartbeat';

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL, name: 'worker' });
const db = createDb(config.DATABASE_URL);

async function heartbeat(): Promise<void> {
  try {
    await db.$queryRaw`SELECT 1`;
    await writeFile(HEARTBEAT_FILE, String(Date.now()));
  } catch (err) {
    logger.error({ err }, 'heartbeat failed');
  }
}

await db.$connect();
logger.info('worker started');
await heartbeat();
const timer = setInterval(() => void heartbeat(), 30_000);

function shutdown(signal: string): void {
  logger.info({ signal }, 'worker shutting down');
  clearInterval(timer);
  void db.$disconnect().finally(() => process.exit(0));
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
