import { describe, expect, it } from '@jest/globals';
import { ConfigError, loadConfig } from '../../src/shared/config.js';
import { CHUNK_SIZE, MAX_FILE_SIZE, MAX_TOTAL_CHUNKS } from '../../src/shared/constants.js';

const base = {
  DATABASE_URL: 'postgresql://app:s3cr3t-value@db:5432/callsync',
  DATA_DIR: '/data/recordings',
  PUBLIC_BASE_URL: 'https://calls.example.com',
  CORS_ORIGINS: 'https://calls.example.com',
  MASTER_KEY_ID: 'k-2026-12',
};

describe('loadConfig', () => {
  it('parses a valid environment and applies defaults', () => {
    const c = loadConfig(base);
    expect(c.NODE_ENV).toBe('production');
    expect(c.PORT).toBe(3000);
    expect(c.MIN_FREE_DISK_PERCENT).toBe(10);
    expect(c.TMP_CHUNK_MAX_AGE_HOURS).toBe(6);
    expect(c.CORS_ORIGINS).toEqual(['https://calls.example.com']);
    expect(Object.isFrozen(c)).toBe(true);
  });

  it('fails fast when a required variable is missing', () => {
    const rest: Record<string, string> = { ...base };
    delete rest.DATABASE_URL;
    expect(() => loadConfig(rest)).toThrow(ConfigError);
  });

  it('requires https URLs in production', () => {
    expect(() => loadConfig({ ...base, PUBLIC_BASE_URL: 'http://calls.example.com' })).toThrow(
      /PUBLIC_BASE_URL/,
    );
    expect(() => loadConfig({ ...base, CORS_ORIGINS: 'http://evil.example' })).toThrow(
      /CORS_ORIGINS/,
    );
  });

  it('requires a safe MASTER_KEY_ID and defaults the keys directory', () => {
    expect(loadConfig(base).MASTER_KEYS_DIR).toBe('/run/secrets/keys');
    const rest: Record<string, string> = { ...base };
    delete rest.MASTER_KEY_ID;
    expect(() => loadConfig(rest)).toThrow(/MASTER_KEY_ID/);
    expect(() => loadConfig({ ...base, MASTER_KEY_ID: '../k' })).toThrow(/MASTER_KEY_ID/);
  });

  it('rejects a relative DATA_DIR', () => {
    expect(() => loadConfig({ ...base, DATA_DIR: 'data/recordings' })).toThrow(/DATA_DIR/);
  });

  it('never echoes values (which may be secrets) in error messages', () => {
    try {
      loadConfig({ ...base, DATABASE_URL: 'not a url s3cr3t-value' });
      throw new Error('expected failure');
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as Error).message).not.toContain('s3cr3t-value');
    }
  });
});

describe('upload constants', () => {
  it('uses exactly 5 MiB chunks and a 200 MiB cap', () => {
    expect(CHUNK_SIZE).toBe(5 * 1024 * 1024);
    expect(MAX_FILE_SIZE).toBe(200 * 1024 * 1024);
    expect(MAX_TOTAL_CHUNKS).toBe(40);
  });
});
