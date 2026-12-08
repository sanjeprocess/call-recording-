/**
 * wh24-send job: create the WorkHub24 card for an uploaded recording (and optionally
 * attach the audio), exactly once.
 *
 * No duplicate cards:
 *  1. one queued/active job per recording (pg-boss exclusive policy, singletonKey)
 *  2. SELECT ... FOR UPDATE SKIP LOCKED on the recording row; a concurrent run skips
 *  3. if wh24CardId is already set, no card is created
 *  4. optional WH24_DEDUP_LOOKUP finds a card created just before a crash
 *
 * Retries: custom backoff (see backoff.ts) rescheduled as a new job with startAfter.
 * The 8th failure (or any non-retryable one) sets WH24_FAILED, audits and sends an alert.
 */
import type { Prisma } from '../../generated/prisma/client.js';
import { writeAudit } from '../../shared/audit.js';
import { unwrapDataKey, KeyUnwrapError } from '../../shared/crypto/envelope.js';
import type { Keyring } from '../../shared/crypto/keyring.js';
import { CryptoIntegrityError, EncryptedFile } from '../../shared/crypto/segmentedGcm.js';
import type { Db } from '../../shared/db.js';
import { maskPhone, type Logger } from '../../shared/logger.js';
import { resolveRecordingPath } from '../../shared/storage/paths.js';
import type { AlertSender } from '../../shared/wh24/alerts.js';
import type { AttachmentFile } from '../../shared/wh24/client.js';
import { Wh24Error } from '../../shared/wh24/errors.js';
import type { Template, Vars } from '../../shared/wh24/template.js';
import { DEFAULT_BACKOFF, MAX_ATTEMPTS, backoffDelayMs, type BackoffPolicy } from '../backoff.js';

export interface Wh24Api {
  createCard(workflowId: string, template: Template, vars: Vars): Promise<string>;
  findCardByRecordingId(recordingId: string): Promise<string | null>;
  uploadAttachment(cardId: string, file: AttachmentFile, vars: Vars): Promise<void>;
  createCardWithFile(
    workflowId: string,
    template: Template,
    vars: Vars,
    file: AttachmentFile,
  ): Promise<string>;
}

export interface Wh24SendDeps {
  db: Db;
  client: Wh24Api;
  alerter: AlertSender;
  logger: Logger;
  workflowId: string;
  cardTemplate: Template;
  publicBaseUrl: string;
  dedupLookup: boolean;
  /** Config cardFileField: create the card and upload the recording in one multipart request. */
  cardWithFile?: boolean;
  /** Present only when WH24_ATTACH_AUDIO=true (the worker then needs the master keys). */
  attachment?: { keyring: Keyring; dataDir: string } | undefined;
  /** Enqueue the next attempt. `attempt` = number of failures so far. */
  scheduleRetry: (recordingId: string, attempt: number, delayMs: number) => Promise<void>;
  backoff?: BackoffPolicy;
  random?: () => number;
}

export type ProcessResult =
  'done' | 'skipped' | 'locked' | 'missing' | 'retry_scheduled' | 'failed';

type StepResult = 'done' | 'skipped' | 'locked' | 'missing' | 'needs_attachment';

const CARD_TX = { timeout: 2 * 60_000, maxWait: 10_000 };
const ATTACH_TX = { timeout: 12 * 60_000, maxWait: 10_000 };

const EXT: Record<string, string> = {
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/amr': 'amr',
  'audio/mpeg': 'mp3',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
};

type RecordingRow = Prisma.RecordingGetPayload<{
  include: { agent: { select: { displayName: true; email: true } } };
}>;

export class Wh24SendProcessor {
  constructor(private readonly d: Wh24SendDeps) {}

  #vars(rec: RecordingRow): Vars {
    return {
      recordingId: rec.id,
      viewerUrl: `${this.d.publicBaseUrl.replace(/\/+$/, '')}/r/${rec.id}`,
      agentName: rec.agent.displayName,
      agentEmail: rec.agent.email,
      phoneNumber: rec.phoneNumber,
      phoneMasked: rec.phoneNumber ? maskPhone(rec.phoneNumber) : null,
      direction: rec.direction,
      callType: rec.direction === 'INCOMING' ? 'Customer call' : 'Agency call',
      startTime: rec.startTime?.toISOString() ?? null,
      durationSec: rec.durationSec,
      contactName: rec.contactName,
      uploadedAt: rec.uploadedAt?.toISOString() ?? null,
      fileSize: rec.fileSize,
      mimeType: rec.mimeType,
    };
  }

  /** Lock the row for this transaction; null means locked elsewhere or deleted. */
  async #lock(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<RecordingRow | 'locked' | 'missing'> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM recordings WHERE id = ${id}::uuid FOR UPDATE SKIP LOCKED`;
    if (rows.length === 0) {
      return (await tx.recording.count({ where: { id } })) > 0 ? 'locked' : 'missing';
    }
    return tx.recording.findUniqueOrThrow({
      where: { id },
      include: { agent: { select: { displayName: true, email: true } } },
    });
  }

  async process(recordingId: string): Promise<ProcessResult> {
    try {
      const first = await this.#cardStep(recordingId);
      if (first !== 'needs_attachment') return first;
      const second = await this.#attachmentStep(recordingId);
      return second === 'needs_attachment' ? 'done' : second;
    } catch (err) {
      return this.#onFailure(recordingId, err);
    }
  }

  /** Decrypt the stored recording as a stream (never to disk) and hand it to [fn]. */
  async #withAudio<T>(rec: RecordingRow, fn: (file: AttachmentFile) => Promise<T>): Promise<T> {
    const att = this.d.attachment;
    if (!att) throw new Wh24Error('the worker has no access to the recordings', false);
    if (!rec.filePath || !rec.keyId || !rec.wrappedDataKey) {
      throw new Wh24Error('recording has no stored file', false);
    }
    const dataKey = unwrapDataKey(
      rec.wrappedDataKey,
      att.keyring.get(rec.keyId),
      rec.keyId,
      rec.id,
    );
    const file = await EncryptedFile.open(resolveRecordingPath(att.dataDir, rec.filePath), {
      dataKey,
      recordingId: rec.id,
      expectedSize: rec.fileSize,
    });
    try {
      return await fn({
        filename: `${rec.id}.${EXT[rec.mimeType] ?? 'bin'}`,
        mimeType: rec.mimeType,
        size: rec.fileSize,
        stream: file.createReadStream(),
      });
    } finally {
      dataKey.fill(0);
      await file.close();
    }
  }

  async #cardStep(id: string): Promise<StepResult> {
    // With cardWithFile the recording goes inside the card request: no separate attachment step.
    const attach = this.d.attachment !== undefined && !this.d.cardWithFile;
    return this.d.db.$transaction(async (tx) => {
      const rec = await this.#lock(tx, id);
      if (typeof rec === 'string') return rec;
      if (rec.status === 'DONE' || rec.status === 'WH24_FAILED' || rec.status === 'INIT') {
        return 'skipped';
      }
      if (rec.wh24CardId) {
        if (attach) return 'needs_attachment';
        await tx.recording.update({ where: { id }, data: { status: 'DONE', lastError: null } });
        return 'done';
      }
      let cardId = this.d.dedupLookup ? await this.d.client.findCardByRecordingId(id) : null;
      if (cardId) this.d.logger.warn({ recordingId: id }, 'existing WorkHub24 card found; reusing');
      if (!cardId) {
        cardId = this.d.cardWithFile
          ? await this.#withAudio(rec, (file) =>
              this.d.client.createCardWithFile(
                this.d.workflowId,
                this.d.cardTemplate,
                this.#vars(rec),
                file,
              ),
            )
          : await this.d.client.createCard(this.d.workflowId, this.d.cardTemplate, this.#vars(rec));
      }
      await tx.recording.update({
        where: { id },
        data: { wh24CardId: cardId, status: attach ? 'SENT_TO_WH24' : 'DONE', lastError: null },
      });
      this.d.logger.info({ recordingId: id }, 'WorkHub24 card created');
      return attach ? 'needs_attachment' : 'done';
    }, CARD_TX);
  }

  async #attachmentStep(id: string): Promise<StepResult> {
    const att = this.d.attachment;
    if (!att) return 'done';
    return this.d.db.$transaction(async (tx) => {
      const rec = await this.#lock(tx, id);
      if (typeof rec === 'string') return rec;
      if (rec.status !== 'SENT_TO_WH24' || !rec.wh24CardId) return 'skipped';
      const cardId = rec.wh24CardId;
      await this.#withAudio(rec, (file) =>
        this.d.client.uploadAttachment(cardId, file, this.#vars(rec)),
      );
      await tx.recording.update({ where: { id }, data: { status: 'DONE', lastError: null } });
      this.d.logger.info({ recordingId: id }, 'WorkHub24 attachment uploaded');
      return 'done';
    }, ATTACH_TX);
  }

  async #onFailure(id: string, err: unknown): Promise<ProcessResult> {
    let message: string;
    let retryable: boolean;
    if (err instanceof Wh24Error) {
      message = err.message;
      retryable = err.retryable;
    } else if (err instanceof CryptoIntegrityError || err instanceof KeyUnwrapError) {
      message = 'stored recording failed its integrity check';
      retryable = false;
    } else {
      message = 'internal error';
      retryable = true;
    }
    this.d.logger.warn({ recordingId: id, error: message, retryable, err }, 'wh24-send failed');

    const rec = await this.d.db.recording.findUnique({
      where: { id },
      select: { retryCount: true, status: true },
    });
    if (!rec) return 'missing';
    const failures = rec.retryCount + 1;

    if (retryable && failures < MAX_ATTEMPTS) {
      await this.d.db.recording.update({
        where: { id },
        data: { retryCount: failures, lastError: message },
      });
      const delay = backoffDelayMs(failures, this.d.backoff ?? DEFAULT_BACKOFF, this.d.random);
      await this.d.scheduleRetry(id, failures, delay);
      return 'retry_scheduled';
    }

    await this.d.db.recording.update({
      where: { id },
      data: { retryCount: failures, lastError: message, status: 'WH24_FAILED' },
    });
    await writeAudit(this.d.db, {
      action: 'WH24_FAILED',
      resourceId: id,
      metadata: { attempts: failures, error: message },
    });
    await this.d.alerter.send(
      'WH24_FAILED',
      `Recording ${id} could not be sent to WorkHub24 after ${failures} attempt(s): ${message}`,
    );
    return 'failed';
  }
}
