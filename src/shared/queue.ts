import { PgBoss, fromPrisma, type PrismaTransactionLike } from 'pg-boss';
import { QUEUES, QUEUE_SCHEMA } from '../scripts/bootstrapQueue.js';
import type { Logger } from './logger.js';

export { QUEUES };

export interface Wh24SendJob {
  recordingId: string;
}

export interface JobQueue {
  /** Enqueue inside the caller's DB transaction, so the job exists iff the commit succeeds. */
  enqueueWh24Send(tx: PrismaTransactionLike, recordingId: string): Promise<void>;
}

/**
 * Start a pg-boss client as the app role. Schema install/migration is the migrator's
 * job (scripts/bootstrapQueue.ts), so it is switched off here.
 */
export async function startBoss(
  connectionString: string,
  logger: Logger,
  opts: { supervise?: boolean; max?: number } = {},
): Promise<PgBoss> {
  const boss = new PgBoss({
    connectionString,
    schema: QUEUE_SCHEMA,
    migrate: false,
    createSchema: false,
    supervise: opts.supervise ?? false,
    // REINDEX needs table ownership; the app role only has DML.
    reindex: false,
    schedule: false,
    max: opts.max ?? 4,
  });
  boss.on('error', (err: unknown) => {
    logger.error({ err }, 'pg-boss error');
  });
  await boss.start();
  return boss;
}

export class PgBossQueue implements JobQueue {
  constructor(private readonly boss: PgBoss) {}

  async enqueueWh24Send(tx: PrismaTransactionLike, recordingId: string): Promise<void> {
    const job: Wh24SendJob = { recordingId };
    // A null id means a job for this recording is already queued/active (exclusive policy).
    await this.boss.send(QUEUES.WH24_SEND, job, { singletonKey: recordingId, db: fromPrisma(tx) });
  }
}
