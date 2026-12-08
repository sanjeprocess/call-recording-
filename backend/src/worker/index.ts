import { writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { loadConfig } from '../shared/config.js';
import { loadKeyring } from '../shared/crypto/keyring.js';
import { createDb } from '../shared/db.js';
import { createLogger } from '../shared/logger.js';
import { QUEUES, startBoss, type Wh24SendJob } from '../shared/queue.js';
import { Alerter } from '../shared/wh24/alerts.js';
import { Wh24Client } from '../shared/wh24/client.js';
import { createAuthProvider, loadWh24Settings } from '../shared/wh24/config.js';
import { getDiskUsage } from '../shared/storage/disk.js';
import { DiskCheck, retention, tmpCleanup } from './jobs/maintenance.js';
import { Wh24SendProcessor } from './jobs/wh24Send.js';

/** Heartbeat file checked by the container healthcheck (in the /tmp tmpfs). */
export const HEARTBEAT_FILE = '/tmp/worker-heartbeat';

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL, name: 'worker' });
const db = createDb(config.DATABASE_URL);

const wh24 = loadWh24Settings();
const client = new Wh24Client(
  wh24.env.WORKHUB24_API_BASE_URL,
  wh24.file,
  createAuthProvider(wh24, fetch),
);
const alerter = new Alerter(client, wh24.env.WH24_ALERT_WORKFLOW_ID, wh24.file.alertCard, logger);

// Master keys are only mounted into the worker when audio attachments are enabled.
let attachment: { keyring: ReturnType<typeof loadKeyring>['keyring']; dataDir: string } | undefined;
if (wh24.env.WH24_ATTACH_AUDIO) {
  const { keyring, looseFiles } = loadKeyring(config.MASTER_KEYS_DIR, config.MASTER_KEY_ID);
  if (looseFiles.length) logger.warn({ files: looseFiles }, 'master key files are too permissive');
  attachment = { keyring, dataDir: config.DATA_DIR };
}

const boss = await startBoss(config.DATABASE_URL, logger, { supervise: true });

const processor = new Wh24SendProcessor({
  db,
  client,
  alerter,
  logger,
  workflowId: wh24.env.WORKHUB24_WORKFLOW_ID,
  cardTemplate: wh24.file.card,
  publicBaseUrl: config.PUBLIC_BASE_URL,
  dedupLookup: wh24.env.WH24_DEDUP_LOOKUP,
  cardWithFile: wh24.file.cardFileField !== null,
  attachment,
  scheduleRetry: async (recordingId, attempt, delayMs) => {
    const job: Wh24SendJob = { recordingId };
    await boss.send(QUEUES.WH24_SEND, job, {
      // A distinct key per attempt: the current job is still active while we schedule.
      singletonKey: `${recordingId}:retry:${attempt}`,
      startAfter: Math.max(1, Math.ceil(delayMs / 1000)),
    });
  },
});

const JobData = z.object({ recordingId: z.uuid() }).strict();

await boss.work<Wh24SendJob>(
  QUEUES.WH24_SEND,
  { batchSize: 1, pollingIntervalSeconds: 5 },
  async ([job]) => {
    if (!job) return;
    const data = JobData.safeParse(job.data);
    if (!data.success) {
      logger.error({ jobId: job.id }, 'invalid wh24-send job payload; dropped');
      return;
    }
    const result = await processor.process(data.data.recordingId);
    logger.info({ recordingId: data.data.recordingId, result }, 'wh24-send processed');
  },
);

async function heartbeat(): Promise<void> {
  try {
    await db.$queryRaw`SELECT 1`;
    await writeFile(HEARTBEAT_FILE, String(Date.now()));
  } catch (err) {
    logger.error({ err }, 'heartbeat failed');
  }
}

let stopping = false;

/** Run `fn` every `ms` (first run after `firstMs`), never overlapping itself. */
function every(
  name: string,
  ms: number,
  firstMs: number,
  fn: () => Promise<unknown>,
): NodeJS.Timeout[] {
  let running = false;
  const tick = (): void => {
    if (running || stopping) return;
    running = true;
    fn()
      .catch((err: unknown) => {
        logger.error({ job: name, err }, 'scheduled job failed');
      })
      .finally(() => {
        running = false;
      });
  };
  return [setTimeout(tick, firstMs), setInterval(tick, ms)];
}

const diskCheck = new DiskCheck({
  dataDir: config.DATA_DIR,
  usage: getDiskUsage,
  alerter,
  logger,
});
const MIN = 60_000;
const timers = [
  ...every('tmp-cleanup', 30 * MIN, 1 * MIN, () =>
    tmpCleanup({ dataDir: config.DATA_DIR, maxAgeHours: config.TMP_CHUNK_MAX_AGE_HOURS, logger }),
  ),
  ...every('retention', 24 * 60 * MIN, 5 * MIN, () =>
    retention({ db, dataDir: config.DATA_DIR, logger }),
  ),
  ...every('disk-check', 15 * MIN, 2 * MIN, () => diskCheck.run()),
];

logger.info({ attachAudio: wh24.env.WH24_ATTACH_AUDIO }, 'worker started');
await heartbeat();
const timer = setInterval(() => void heartbeat(), 30_000);

function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'worker shutting down');
  clearInterval(timer);
  for (const t of timers) clearTimeout(t);
  setTimeout(() => process.exit(1), 30_000).unref();
  void boss
    .stop({ graceful: true, timeout: 20_000, close: true })
    .catch(() => undefined)
    .then(() => db.$disconnect())
    .finally(() => process.exit(0));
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
