export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * A WorkHub24 call failed. `message` is safe to store in recordings.lastError and to put
 * in alerts: it never contains response bodies, credentials, tokens or phone numbers.
 */
export class Wh24Error extends Error {
  constructor(
    message: string,
    /** Worth retrying later (network, timeout, 408, 429, 5xx). */
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message.slice(0, 200));
    this.name = 'Wh24Error';
  }

  static retryableStatus(status: number): boolean {
    return status === 408 || status === 429 || status >= 500;
  }
}
