/**
 * WorkHub24 settings, used by the worker only.
 *
 * - Env (validated here): auth mode, base URL, workflow ids, feature flags, secret FILE paths.
 * - config file (WH24_CONFIG_FILE, JSON, not secret): API paths, field keys and card templates.
 *   See config/workhub24.example.json. Real field keys are deployment config; they are never
 *   hardcoded or guessed.
 * - Secrets (API key / OAuth client secret) are read from files under /run/secrets/wh24.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ApiKeyAuth, OAuthClientCredentials, type AuthProvider } from './auth.js';
import type { FetchFn } from './errors.js';
import { ALERT_VARS, CARD_VARS, assertTemplateVars, type Template } from './template.js';

const absolutePath = z
  .string()
  .min(1)
  .refine((p) => path.isAbsolute(p), 'must be an absolute path');
const boolFlag = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');
const WorkflowId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
    WH24_AUTH_MODE: z.enum(['apikey', 'oauth']),
    WORKHUB24_API_BASE_URL: z.url({ protocol: /^https?$/ }),
    WORKHUB24_WORKFLOW_ID: WorkflowId,
    WH24_ALERT_WORKFLOW_ID: WorkflowId,
    WH24_CONFIG_FILE: absolutePath.default('/run/config/workhub24.json'),
    WH24_API_KEY_FILE: absolutePath.default('/run/secrets/wh24/api_key'),
    WH24_CLIENT_ID: z.string().min(1).max(256).optional(),
    WH24_CLIENT_SECRET_FILE: absolutePath.default('/run/secrets/wh24/client_secret'),
    /** Upload the decrypted audio to the card as an attachment (streamed, never to disk). */
    WH24_ATTACH_AUDIO: boolFlag,
    /** Before creating a card, search for an existing one carrying this recordingId. */
    WH24_DEDUP_LOOKUP: boolFlag,
  })
  .superRefine((e, ctx) => {
    if (e.NODE_ENV === 'production' && !e.WORKHUB24_API_BASE_URL.startsWith('https://')) {
      ctx.addIssue({ code: 'custom', path: ['WORKHUB24_API_BASE_URL'], message: 'must be https' });
    }
    if (e.WH24_AUTH_MODE === 'oauth' && !e.WH24_CLIENT_ID) {
      ctx.addIssue({ code: 'custom', path: ['WH24_CLIENT_ID'], message: 'required for oauth' });
    }
  });

/** Field keys; "<...>" means an unreplaced placeholder from the example file. */
const TemplateKey = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^<>]+$/, 'replace the <PLACEHOLDER> keys with real WorkHub24 field keys');
const TemplateSchema: z.ZodType<Template> = z.lazy(() =>
  z.union([
    z.string().max(4000),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(TemplateSchema).max(200),
    z.record(TemplateKey, TemplateSchema),
  ]),
);
const ObjectTemplate = z.record(TemplateKey, TemplateSchema);

/** URL path with {placeholders}; values are URL-encoded when substituted. */
const pathTemplate = (required: string) =>
  z
    .string()
    .max(500)
    .regex(/^\/[A-Za-z0-9\-._~/{}]*$/, 'must be a URL path')
    .refine((p) => p.includes(`{${required}}`), `must contain {${required}}`);
const JsonPath = z.string().regex(/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/);
const FieldName = z.string().regex(/^[A-Za-z0-9_.[\]-]{1,100}$/);

const fileSchema = z
  .object({
    _comment: z.string().optional(),
    cardsPath: pathTemplate('workflowId'),
    cardIdPath: JsonPath.default('id'),
    /**
     * When set, cards are created as multipart/form-data: the card template's fields as form
     * fields, plus the recording file in this field (e.g. "callRecordingForMP3").
     * Needs WH24_ATTACH_AUDIO=true (the worker must decrypt the audio).
     */
    cardFileField: FieldName.nullable().default(null),
    card: ObjectTemplate,
    alertCard: ObjectTemplate,
    apiKeyHeader: z
      .string()
      .regex(/^[A-Za-z0-9-]{1,64}$/)
      .default('Authorization'),
    apiKeyPrefix: z
      .string()
      .max(32)
      .regex(/^[\x20-\x7e]*$/)
      .default('Bearer '),
    oauth: z
      .object({
        tokenUrl: z.url({ protocol: /^https?$/ }),
        style: z.enum(['json', 'form']).default('json'),
        scope: z.string().max(500).optional(),
      })
      .strict()
      .nullable()
      .default(null),
    dedupLookup: z
      .object({
        pathTemplate: pathTemplate('recordingId'),
        /** Where the result list is in the response ("" = the response itself). */
        resultsPath: z.union([JsonPath, z.literal('')]).default(''),
        idPath: JsonPath.default('id'),
      })
      .strict()
      .nullable()
      .default(null),
    attachment: z
      .object({
        pathTemplate: pathTemplate('cardId'),
        method: z.enum(['POST', 'PUT']).default('POST'),
        fieldName: FieldName.default('file'),
        fields: z.record(FieldName, TemplateSchema).default({}),
      })
      .strict()
      .nullable()
      .default(null),
  })
  .strict();

export type Wh24Env = z.output<typeof envSchema>;
export type Wh24FileConfig = z.output<typeof fileSchema>;

export interface Wh24Settings {
  env: Wh24Env;
  file: Wh24FileConfig;
}

export class Wh24ConfigError extends Error {
  constructor(issues: string[]) {
    super(`Invalid WorkHub24 configuration: ${issues.join('; ')}`);
    this.name = 'Wh24ConfigError';
  }
}

const issuesOf = (e: z.ZodError, prefix = ''): string[] =>
  e.issues.map((i) => `${prefix}${i.path.join('.')}: ${i.message}`);

export function parseWh24Settings(env: NodeJS.ProcessEnv, fileJson: unknown): Wh24Settings {
  const e = envSchema.safeParse(env);
  if (!e.success) throw new Wh24ConfigError(issuesOf(e.error));
  const f = fileSchema.safeParse(fileJson);
  if (!f.success) throw new Wh24ConfigError(issuesOf(f.error, 'config file: '));
  const s = { env: e.data, file: f.data };

  const problems: string[] = [];
  const check = (fn: () => void): void => {
    try {
      fn();
    } catch (err) {
      problems.push((err as Error).message);
    }
  };
  check(() => {
    assertTemplateVars(s.file.card, CARD_VARS, 'card');
  });
  check(() => {
    assertTemplateVars(s.file.alertCard, ALERT_VARS, 'alertCard');
  });
  if (s.file.attachment) {
    const fields = s.file.attachment.fields;
    check(() => {
      assertTemplateVars(fields, CARD_VARS, 'attachment.fields');
    });
  }
  if (s.env.WH24_AUTH_MODE === 'oauth' && !s.file.oauth) {
    problems.push('config file: oauth section is required when WH24_AUTH_MODE=oauth');
  }
  if (
    s.env.NODE_ENV === 'production' &&
    s.file.oauth &&
    !s.file.oauth.tokenUrl.startsWith('https://')
  ) {
    problems.push('config file: oauth.tokenUrl must be https');
  }
  if (s.env.WH24_DEDUP_LOOKUP && !s.file.dedupLookup) {
    problems.push('config file: dedupLookup is required when WH24_DEDUP_LOOKUP=true');
  }
  if (s.env.WH24_ATTACH_AUDIO && !s.file.attachment && !s.file.cardFileField) {
    problems.push(
      'config file: attachment or cardFileField is required when WH24_ATTACH_AUDIO=true',
    );
  }
  if (s.file.cardFileField && !s.env.WH24_ATTACH_AUDIO) {
    problems.push('cardFileField needs WH24_ATTACH_AUDIO=true (the worker must read the audio)');
  }
  if (problems.length) throw new Wh24ConfigError(problems);
  return s;
}

export function loadWh24Settings(env: NodeJS.ProcessEnv = process.env): Wh24Settings {
  const file = env.WH24_CONFIG_FILE ?? '/run/config/workhub24.json';
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Wh24ConfigError([`config file ${file} is missing or not valid JSON`]);
  }
  return parseWh24Settings(env, json);
}

function readSecret(file: string, what: string): string {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    throw new Wh24ConfigError([`${what} file is missing or unreadable`]);
  }
}

export function createAuthProvider(s: Wh24Settings, fetchFn: FetchFn): AuthProvider {
  if (s.env.WH24_AUTH_MODE === 'apikey') {
    return new ApiKeyAuth(
      readSecret(s.env.WH24_API_KEY_FILE, 'WorkHub24 API key'),
      s.file.apiKeyHeader,
      s.file.apiKeyPrefix,
    );
  }
  const oauth = s.file.oauth;
  if (!oauth || !s.env.WH24_CLIENT_ID) throw new Wh24ConfigError(['oauth settings missing']);
  return new OAuthClientCredentials({
    tokenUrl: oauth.tokenUrl,
    style: oauth.style,
    scope: oauth.scope,
    clientId: s.env.WH24_CLIENT_ID,
    clientSecret: readSecret(s.env.WH24_CLIENT_SECRET_FILE, 'WorkHub24 client secret'),
    fetch: fetchFn,
  });
}
