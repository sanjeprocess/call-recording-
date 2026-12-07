/** Retry policy for WorkHub24 delivery (deterministic in tests via an injected random). */

/** The 8th failure marks the recording WH24_FAILED. */
export const MAX_ATTEMPTS = 8;

export interface BackoffPolicy {
  baseMs: number;
  capMs: number;
}

export const DEFAULT_BACKOFF: BackoffPolicy = { baseMs: 30_000, capMs: 30 * 60_000 };

/**
 * Delay before the next attempt after `failures` failures (1-based):
 * full jitter over [0, min(cap, base * 2^(failures-1))].
 */
export function backoffDelayMs(
  failures: number,
  policy: BackoffPolicy = DEFAULT_BACKOFF,
  random: () => number = Math.random,
): number {
  if (!Number.isInteger(failures) || failures < 1) throw new RangeError('failures must be >= 1');
  const ceiling = Math.min(policy.capMs, policy.baseMs * 2 ** Math.min(failures - 1, 30));
  return Math.floor(random() * ceiling);
}
