import type { PrismaTransactionLike } from 'pg-boss';
import type { JobQueue } from '../../src/shared/queue.js';

/** Records enqueued jobs instead of talking to pg-boss. */
export class FakeQueue implements JobQueue {
  readonly sent: string[] = [];
  readonly keys: string[] = [];
  fail = false;

  enqueueWh24Send(
    _tx: PrismaTransactionLike,
    recordingId: string,
    singletonKey: string = recordingId,
  ): Promise<void> {
    if (this.fail) return Promise.reject(new Error('queue unavailable'));
    this.sent.push(recordingId);
    this.keys.push(singletonKey);
    return Promise.resolve();
  }
}
