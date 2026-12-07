import type { PrismaTransactionLike } from 'pg-boss';
import type { JobQueue } from '../../src/shared/queue.js';

/** Records enqueued jobs instead of talking to pg-boss. */
export class FakeQueue implements JobQueue {
  readonly sent: string[] = [];
  fail = false;

  enqueueWh24Send(_tx: PrismaTransactionLike, recordingId: string): Promise<void> {
    if (this.fail) return Promise.reject(new Error('queue unavailable'));
    this.sent.push(recordingId);
    return Promise.resolve();
  }
}
