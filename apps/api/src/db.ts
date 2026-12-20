import { PrismaLibSql } from '@prisma/adapter-libsql';
import { PrismaClient } from '@prisma/client';
import { env } from './env.js';

/**
 * One client for the process. Queries never leave the repository layer, so this
 * module is imported only from repositories and health checks.
 *
 * Two deployment modes are supported:
 * - remote-only: TURSO_DATABASE_URL=libsql://... (+ TURSO_AUTH_TOKEN)
 * - embedded replica sync: TURSO_DATABASE_URL=file:/data/app.db,
 *   TURSO_SYNC_URL=libsql://... and TURSO_AUTH_TOKEN
 */
const adapterConfig = env.TURSO_SYNC_URL
  ? {
      url: env.TURSO_DATABASE_URL,
      syncUrl: env.TURSO_SYNC_URL,
      syncInterval: 30_000,
      readYourWrites: true,
      ...(env.TURSO_AUTH_TOKEN ? { authToken: env.TURSO_AUTH_TOKEN } : {}),
    }
  : {
      url: env.TURSO_DATABASE_URL,
      ...(env.TURSO_AUTH_TOKEN ? { authToken: env.TURSO_AUTH_TOKEN } : {}),
    };

// ISO-8601 timestamps keep SQLite rows readable and timezone-consistent with the API.
const adapter = new PrismaLibSql(adapterConfig, { timestampFormat: 'iso8601' });

export const prisma = new PrismaClient({
  adapter,
  log: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});
