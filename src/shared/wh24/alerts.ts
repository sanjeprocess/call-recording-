/**
 * Operational alerts are WorkHub24 cards in a separate workflow (WH24_ALERT_WORKFLOW_ID).
 * If WorkHub24 itself is unreachable, the fallback is an error-level log line.
 * Messages must not contain PII (no phone numbers or names): ids and error summaries only.
 */
import type { Logger } from '../logger.js';
import type { Template, Vars } from './template.js';

export const ALERT_KINDS = [
  'WH24_FAILED',
  'DISK_HIGH',
  'BACKUP_FAILED',
  'CERT_RENEW_FAILED',
  'TEST',
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export interface CardCreator {
  createCard(workflowId: string, template: Template, vars: Vars): Promise<string>;
}

export interface AlertSender {
  /** Resolves true when the card was created, false when it fell back to the log. */
  send(kind: AlertKind, message: string): Promise<boolean>;
}

export class Alerter implements AlertSender {
  constructor(
    private readonly client: CardCreator,
    private readonly workflowId: string,
    private readonly template: Template,
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async send(kind: AlertKind, message: string): Promise<boolean> {
    const alertMessage = message.replace(/[\p{Cc}]/gu, ' ').slice(0, 1000);
    try {
      await this.client.createCard(this.workflowId, this.template, {
        alertKind: kind,
        alertMessage,
        occurredAt: this.now().toISOString(),
      });
      this.logger.warn({ alertKind: kind }, 'alert sent to WorkHub24');
      return true;
    } catch (err) {
      this.logger.error(
        { alertKind: kind, alertMessage, cause: (err as Error).message },
        'ALERT could not be delivered to WorkHub24',
      );
      return false;
    }
  }
}
