import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { Writable } from 'node:stream';
import { Keyring } from '../../src/shared/crypto/keyring.js';
import { loadConfig, type AppConfig } from '../../src/shared/config.js';
import { createLogger, type Logger } from '../../src/shared/logger.js';

export const TEST_KEY_ID = 'test-key-1';

/** In-memory master keys, random per test run. */
export function testKeyring(): Keyring {
  return new Keyring({ [TEST_KEY_ID]: randomBytes(32), 'old-key-0': randomBytes(32) }, TEST_KEY_ID);
}

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgresql://user:pw@localhost:5432/db',
    DATA_DIR: os.tmpdir(),
    PUBLIC_BASE_URL: 'https://calls.example.test',
    CORS_ORIGINS: 'https://calls.example.test',
    MASTER_KEY_ID: TEST_KEY_ID,
    ...overrides,
  });
}

/** Logger that captures JSON lines in memory, for redaction assertions. */
export function captureLogger(level = 'info'): { logger: Logger; lines: () => string[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(chunk.toString('utf8'));
      cb();
    },
  });
  const logger = createLogger({ level, name: 'test' }, stream);
  return { logger, lines: () => chunks.join('').split('\n').filter(Boolean) };
}

export function silentLogger(): Logger {
  return createLogger({ level: 'silent', name: 'test' });
}
