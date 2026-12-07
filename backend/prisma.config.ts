import { defineConfig } from 'prisma/config';

// DATABASE_URL here is the schema-owner (migrator) connection, never the app role.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL ?? '' },
});
