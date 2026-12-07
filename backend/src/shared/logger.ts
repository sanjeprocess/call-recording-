import { pino, type Logger, type DestinationStream } from 'pino';

export type { Logger };

/** Mask a phone number for logs: 0771234551 -> 07******51. */
export function maskPhone(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '[REDACTED]';
  const digits = String(value).replace(/\D/g, '');
  if (digits.length <= 4) return '*'.repeat(digits.length);
  return `${digits.slice(0, 2)}${'*'.repeat(digits.length - 4)}${digits.slice(-2)}`;
}

const SECRET_KEYS = [
  'password',
  'passwordHash',
  'token',
  'accessToken',
  'refreshToken',
  'csrfToken',
  'masterKey',
  'dataKey',
  'wrappedDataKey',
  'apiKey',
  'clientSecret',
  'authorization',
  'cookie',
];
const PHONE_KEYS = ['phoneNumber'];

function paths(keys: string[]): string[] {
  return keys.flatMap((k) => [k, `*.${k}`, `*.*.${k}`]);
}

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'req.headers["x-chunk-sha256"]',
  'res.headers["set-cookie"]',
  ...paths(SECRET_KEYS),
  ...paths(PHONE_KEYS),
];

export function createLogger(
  opts: { level: string; name?: string },
  destination?: DestinationStream,
): Logger {
  return pino(
    {
      name: opts.name ?? 'call-sync',
      level: opts.level,
      base: { svc: opts.name ?? 'call-sync' },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: {
        paths: REDACT_PATHS,
        censor: (value: unknown, path: string[]) =>
          PHONE_KEYS.includes(path[path.length - 1] ?? '') ? maskPhone(value) : '[REDACTED]',
      },
      serializers: { err: pino.stdSerializers.err },
    },
    destination,
  );
}
