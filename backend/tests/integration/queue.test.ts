import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { PgBoss } from 'pg-boss';
import { PgBossQueue, QUEUES, startBoss } from '../../src/shared/queue.js';
import type { Db } from '../../src/shared/db.js';
import { silentLogger } from '../helpers/testEnv.js';
import { APP_DB_URL } from './dbEnv.js';
import { testDb } from './fixtures.js';

let db: Db;
let boss: PgBoss;
let queue: PgBossQueue;

beforeAll(async () => {
  db = testDb();
  // As the least-privilege app role, with schema migration off (as in production).
  boss = await startBoss(APP_DB_URL, silentLogger());
  queue = new PgBossQueue(boss);
});
afterAll(async () => {
  await boss.stop({ graceful: false, close: true });
  await db.$disconnect();
});

const jobsFor = (id: string) => boss.findJobs(QUEUES.WH24_SEND, { key: id });

describe('pg-boss queue (app role)', () => {
  it('enqueues inside the caller transaction', async () => {
    const id = randomUUID();
    await db.$transaction(async (tx) => {
      await queue.enqueueWh24Send(tx, id);
    });
    const jobs = await jobsFor(id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.data).toEqual({ recordingId: id });
  });

  it('a rolled-back transaction leaves no job', async () => {
    const id = randomUUID();
    await expect(
      db.$transaction(async (tx) => {
        await queue.enqueueWh24Send(tx, id);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await jobsFor(id)).toHaveLength(0);
  });

  it('allows only one queued job per recording (exclusive policy)', async () => {
    const id = randomUUID();
    for (let i = 0; i < 3; i++) {
      await db.$transaction(async (tx) => {
        await queue.enqueueWh24Send(tx, id);
      });
    }
    expect(await jobsFor(id)).toHaveLength(1);
  });

  it('the app role cannot change the pg-boss schema', async () => {
    await expect(db.$executeRawUnsafe('DROP TABLE pgboss.version')).rejects.toThrow();
    await expect(db.$executeRawUnsafe('CREATE TABLE pgboss.evil (id int)')).rejects.toThrow();
  });
});
