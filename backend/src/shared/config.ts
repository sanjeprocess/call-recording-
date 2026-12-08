import path from 'node:path';
import { z } from 'zod';
import { KEY_ID_RE } from './crypto/ids.js';

const absolutePath = z
  .string()
  .min(1)
  .refine((p) => path.isAbsolute(p), 'must be an absolute path');

const originList = z
  .string()
  .default('')
  .transform((s) =>
    s
      .split(',')
      .map((o) => o.trim())
      .filter((o) => o.length > 0),
  )
  .pipe(z.array(z.url({ protocol: /^https?$/ })));

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    DATA_DIR: absolutePath,
    PUBLIC_BASE_URL: z.url({ protocol: /^https?$/ }),
    CORS_ORIGINS: originList,
    MIN_FREE_DISK_PERCENT: z.coerce.number().min(1).max(90).default(10),
    TMP_CHUNK_MAX_AGE_HOURS: z.coerce.number().int().min(1).max(168).default(6),
    RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
    JWT_PRIVATE_KEY_FILE: absolutePath.default('/run/secrets/jwt_private.pem'),
    /**
     * true: a new phone must be approved by an admin before it can upload.
     * false (default): a phone can be used straight after sign-in (still audited, still
     * revocable; to block a person, deactivate their account).
     */
    REQUIRE_DEVICE_APPROVAL: z
      .enum(['true', 'false', '1', '0'])
      .default('false')
      .transform((v) => v === 'true' || v === '1'),
    /** Self sign-up from the app (always creates an AGENT). false = admins create accounts. */
    ALLOW_SIGNUP: z
      .enum(['true', 'false', '1', '0'])
      .default('true')
      .transform((v) => v === 'true' || v === '1'),
    /** Directory of <keyId>.key master key files (mounted read-only). */
    MASTER_KEYS_DIR: absolutePath.default('/run/secrets/keys'),
    /** Key used to wrap new data keys. */
    MASTER_KEY_ID: z.string().regex(KEY_ID_RE, 'lowercase letters, digits and dashes only'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production') {
      if (!env.PUBLIC_BASE_URL.startsWith('https://')) {
        ctx.addIssue({
          code: 'custom',
          path: ['PUBLIC_BASE_URL'],
          message: 'must be https in production',
        });
      }
      for (const o of env.CORS_ORIGINS) {
        if (!o.startsWith('https://')) {
          ctx.addIssue({
            code: 'custom',
            path: ['CORS_ORIGINS'],
            message: 'origins must be https in production',
          });
        }
      }
    }
  });

export type AppConfig = Readonly<z.output<typeof envSchema>>;

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid configuration: ${issues.join('; ')}`);
    this.name = 'ConfigError';
  }
}

/**
 * Parse and validate configuration. Error messages name the offending variable
 * but never echo its value (values may be secrets).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  return Object.freeze(result.data);
}
