import { randomUUID } from 'node:crypto';
import os from 'node:os';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../../src/api/app.js';
import type { DeviceStatus, Role } from '../../src/generated/prisma/enums.js';
import { hashPassword } from '../../src/shared/auth/passwords.js';
import type { AppConfig } from '../../src/shared/config.js';
import { createDb, type Db } from '../../src/shared/db.js';
import { testTokens } from '../helpers/keys.js';
import type { Keyring } from '../../src/shared/crypto/keyring.js';
import type { JobQueue } from '../../src/shared/queue.js';
import type { DiskUsage } from '../../src/shared/storage/disk.js';
import { FakeQueue } from '../helpers/fakeQueue.js';
import { silentLogger, testConfig, testKeyring } from '../helpers/testEnv.js';
import { APP_DB_URL } from './dbEnv.js';

export const PASSWORD = 'correct-horse-battery-staple';
let passwordHash: Promise<string> | undefined;

export function testDb(): Db {
  return createDb(APP_DB_URL);
}

export interface BuildOptions {
  config?: Record<string, string>;
  keyring?: Keyring;
  queue?: JobQueue;
  diskUsage?: (dir: string) => Promise<DiskUsage>;
}

export function buildApp(
  db: Db,
  opts: BuildOptions = {},
): {
  app: Express;
  config: AppConfig;
  keyring: Keyring;
  queue: JobQueue;
} {
  const config = testConfig({ DATA_DIR: os.tmpdir(), ...opts.config });
  const keyring = opts.keyring ?? testKeyring();
  const queue = opts.queue ?? new FakeQueue();
  const app = createApp({
    config,
    logger: silentLogger(),
    db,
    tokens: testTokens(),
    keyring,
    queue,
    // Hermetic by default: tests must not depend on the host's real free space.
    diskUsage:
      opts.diskUsage ??
      (() =>
        Promise.resolve({ totalBytes: 100e9, freeBytes: 50e9, freePercent: 50, usedPercent: 50 })),
    checks: { db: () => Promise.resolve(), storage: () => Promise.resolve() },
  });
  return { app, config, keyring, queue };
}

export async function createAgent(
  db: Db,
  opts: { role?: Role; supervisorId?: string | null; isActive?: boolean } = {},
) {
  passwordHash ??= hashPassword(PASSWORD);
  return db.agent.create({
    data: {
      email: `u-${randomUUID()}@example.com`,
      displayName: 'Test User',
      passwordHash: await passwordHash,
      role: opts.role ?? 'AGENT',
      supervisorId: opts.supervisorId ?? null,
      isActive: opts.isActive ?? true,
    },
  });
}

export async function createDevice(db: Db, agentId: string, status: DeviceStatus = 'ACTIVE') {
  return db.device.create({
    data: { agentId, deviceId: `dev-${randomUUID()}`, model: 'Pixel 9', status },
  });
}

/** A distinct client IP per call, so per-IP rate limits don't interfere with other assertions. */
export function freshIp(): string {
  const n = Math.floor(Math.random() * 250) + 1;
  const m = Math.floor(Math.random() * 250) + 1;
  return `10.${n}.${m}.${Math.floor(Math.random() * 250) + 1}`;
}

export async function loginAs(
  app: Express,
  email: string,
  deviceId: string,
  password = PASSWORD,
): Promise<request.Response> {
  return request(app)
    .post('/auth/login')
    .set('X-Forwarded-For', freshIp())
    .send({ email, password, deviceId, deviceModel: 'Pixel 9' });
}

/** Create an agent + ACTIVE device and log in. */
export async function session(
  app: Express,
  db: Db,
  opts: { role?: Role; supervisorId?: string | null } = {},
) {
  const agent = await createAgent(db, opts);
  const device = await createDevice(db, agent.id, 'ACTIVE');
  const res = await loginAs(app, agent.email, device.deviceId);
  if (res.status !== 200)
    throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  const body = res.body as { accessToken: string; refreshToken: string };
  return { agent, device, accessToken: body.accessToken, refreshToken: body.refreshToken };
}
