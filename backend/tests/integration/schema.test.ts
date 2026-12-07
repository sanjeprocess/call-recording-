import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import pg from 'pg';
import { createDb, type Db } from '../../src/shared/db.js';
import { APP_DB_URL, OWNER_DB_URL } from './dbEnv.js';

describe('database schema and privileges', () => {
  let app: Db;
  let owner: pg.Client;

  beforeAll(async () => {
    app = createDb(APP_DB_URL);
    owner = new pg.Client({ connectionString: OWNER_DB_URL });
    await owner.connect();
  });

  afterAll(async () => {
    await app.$disconnect();
    await owner.end();
  });

  it('app role can insert and read audit logs', async () => {
    const row = await app.auditLog.create({
      data: { action: 'LOGIN_SUCCESS', resourceId: 'not-a-foreign-key', ip: '127.0.0.1' },
    });
    const found = await app.auditLog.findUnique({ where: { id: row.id } });
    expect(found?.resourceId).toBe('not-a-foreign-key');
  });

  it('app role cannot UPDATE or DELETE audit logs (privileges)', async () => {
    const row = await app.auditLog.create({ data: { action: 'LOGOUT' } });
    await expect(
      app.auditLog.update({ where: { id: row.id }, data: { action: 'LOGIN_SUCCESS' } }),
    ).rejects.toThrow();
    await expect(app.auditLog.delete({ where: { id: row.id } })).rejects.toThrow();
  });

  it('even the owner cannot UPDATE, DELETE or TRUNCATE audit logs (trigger)', async () => {
    await expect(owner.query(`UPDATE audit_logs SET "ip" = 'x'`)).rejects.toThrow(/append-only/);
    await expect(owner.query('DELETE FROM audit_logs')).rejects.toThrow(/append-only/);
    await expect(owner.query('TRUNCATE audit_logs')).rejects.toThrow(/append-only/);
  });

  it('app role cannot create tables or touch the migrations table', async () => {
    await expect(app.$executeRawUnsafe('CREATE TABLE evil (id int)')).rejects.toThrow();
    await expect(app.$queryRawUnsafe('SELECT * FROM _prisma_migrations')).rejects.toThrow();
  });

  it('enforces recording check constraints', async () => {
    const agent = await app.agent.create({
      data: { email: 'schema-test@example.com', passwordHash: 'x', displayName: 'T' },
    });
    const device = await app.device.create({
      data: { agentId: agent.id, deviceId: 'dev-1', model: 'Pixel' },
    });
    const base = {
      agentId: agent.id,
      deviceId: device.id,
      mimeType: 'audio/mp4',
      totalChunks: 1,
      sha256: 'a'.repeat(64),
    };
    await expect(
      app.recording.create({
        data: { ...base, id: crypto.randomUUID(), fileSize: 200 * 1024 * 1024 + 1 },
      }),
    ).rejects.toThrow();
    await expect(
      app.recording.create({
        data: { ...base, id: crypto.randomUUID(), fileSize: 10, sha256: 'Z'.repeat(64) },
      }),
    ).rejects.toThrow();
    await expect(
      app.agent.create({
        data: { email: 'UPPER@example.com', passwordHash: 'x', displayName: 'U' },
      }),
    ).rejects.toThrow();
  });
});
