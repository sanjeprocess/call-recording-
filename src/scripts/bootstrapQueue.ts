/**
 * Install/upgrade the pg-boss schema and queues as the schema OWNER, then grant the
 * least-privilege app role only what it needs. Runs in the migrator container after
 * `prisma migrate deploy`:
 *
 *   MIGRATE_DATABASE_URL=postgresql://callsync_owner:...@postgres:5432/callsync \
 *     node dist/scripts/bootstrapQueue.js
 *
 * The api and worker start pg-boss with migrate/createSchema OFF, so the app role
 * never needs DDL rights.
 *
 * Self-contained on purpose (no relative imports): the integration-test global setup
 * runs this file directly with Node's type stripping.
 */
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { PgBoss, type Queue } from 'pg-boss';

export const QUEUE_SCHEMA = 'pgboss';
const APP_ROLE = 'callsync_app';

export const QUEUES = {
  /** One job per uploaded recording: create the WorkHub24 card. */
  WH24_SEND: 'wh24-send',
} as const;

/**
 * Retries are handled by the worker itself (deterministic backoff, see PLAN), so pg-boss
 * retries are off. `exclusive` + singletonKey=recordingId allows at most one queued or
 * active job per recording.
 */
export const QUEUE_DEFS: Queue[] = [
  {
    name: QUEUES.WH24_SEND,
    policy: 'exclusive',
    retryLimit: 0,
    expireInSeconds: 300,
    deleteAfterSeconds: 7 * 24 * 3600,
  },
];

const GRANTS = [
  `GRANT USAGE ON SCHEMA ${QUEUE_SCHEMA} TO ${APP_ROLE}`,
  `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${QUEUE_SCHEMA} TO ${APP_ROLE}`,
  `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${QUEUE_SCHEMA} TO ${APP_ROLE}`,
  `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${QUEUE_SCHEMA} TO ${APP_ROLE}`,
  `ALTER DEFAULT PRIVILEGES IN SCHEMA ${QUEUE_SCHEMA} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP_ROLE}`,
  `ALTER DEFAULT PRIVILEGES IN SCHEMA ${QUEUE_SCHEMA} GRANT USAGE, SELECT ON SEQUENCES TO ${APP_ROLE}`,
  `ALTER DEFAULT PRIVILEGES IN SCHEMA ${QUEUE_SCHEMA} GRANT EXECUTE ON FUNCTIONS TO ${APP_ROLE}`,
];

export async function bootstrapQueue(ownerUrl: string): Promise<void> {
  const boss = new PgBoss({
    connectionString: ownerUrl,
    schema: QUEUE_SCHEMA,
    migrate: true,
    createSchema: true,
    supervise: false,
    schedule: false,
    max: 2,
  });
  boss.on('error', () => undefined); // surfaced through the awaited calls below
  await boss.start();
  try {
    for (const def of QUEUE_DEFS) {
      const { name, policy, ...options } = def;
      const existing = await boss.getQueue(name);
      if (!existing) {
        await boss.createQueue(name, { policy, ...options });
      } else if (existing.policy !== policy) {
        // pg-boss cannot change a policy in place; refuse rather than silently diverge.
        throw new Error(`queue ${name} has policy ${existing.policy}, expected ${policy ?? ''}`);
      } else {
        await boss.updateQueue(name, options);
      }
    }
  } finally {
    await boss.stop({ graceful: false, close: true });
  }

  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    for (const sql of GRANTS) await client.query(sql);
  } finally {
    await client.end();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const url = process.env.MIGRATE_DATABASE_URL;
  if (!url) {
    process.stderr.write('MIGRATE_DATABASE_URL is not set\n');
    process.exit(1);
  }
  bootstrapQueue(url).then(
    () => {
      process.stdout.write('pg-boss schema and queues ready\n');
    },
    (err: unknown) => {
      // Message only: a connection error could otherwise echo the connection string.
      process.stderr.write(
        `queue bootstrap failed: ${err instanceof Error ? err.message.replace(/postgres(ql)?:\/\/\S+/g, '[url]') : 'unknown error'}\n`,
      );
      process.exit(1);
    },
  );
}
