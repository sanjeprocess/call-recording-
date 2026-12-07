import { execFileSync } from 'node:child_process';
import pg from 'pg';

// Loaded by Node's native ESM loader (not ts-jest), so it cannot import ./dbEnv.js.
// Keep in sync with tests/integration/dbEnv.ts.
const OWNER_DB_URL =
  process.env.TEST_OWNER_DATABASE_URL ??
  'postgresql://callsync_owner:test_owner_pw_not_secret@127.0.0.1:54329/callsync_test';

/** Reset the test database schema and apply all migrations as the owner role. */
export default async function globalSetup(): Promise<void> {
  const client = new pg.Client({ connectionString: OWNER_DB_URL });
  try {
    await client.connect();
  } catch (err) {
    throw new Error(
      `Integration DB not reachable. Run "npm run test:db:up" first. (${(err as Error).message})`,
      { cause: err },
    );
  }
  await client.query('DROP SCHEMA IF EXISTS pgboss CASCADE');
  await client.query('DROP SCHEMA IF EXISTS public CASCADE');
  await client.query('CREATE SCHEMA public');
  await client.end();

  const env = { ...process.env, MIGRATE_DATABASE_URL: OWNER_DB_URL };
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    env,
    stdio: 'pipe',
  });
  // Same pg-boss install + grants as the production migrator (run via Node type stripping).
  execFileSync(process.execPath, ['src/scripts/bootstrapQueue.ts'], { env, stdio: 'pipe' });
}
