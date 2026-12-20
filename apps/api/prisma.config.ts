import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // Prisma CLI only needs a SQLite URL to generate migrations locally.
    // Production Turso migration is applied by scripts/apply-turso-migrations.mjs.
    url: process.env.DATABASE_URL ?? 'file:./prisma/dev.db',
  },
});
