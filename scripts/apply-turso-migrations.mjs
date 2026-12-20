#!/usr/bin/env node
/**
 * Apply SQLite/Turso migrations to a remote libSQL database or local file.
 * Credentials are read from TURSO_DATABASE_URL and TURSO_AUTH_TOKEN.
 */
import { createClient } from '@libsql/client';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const url = process.env.TURSO_DATABASE_URL;
const authToken = process.env.TURSO_AUTH_TOKEN;
if (!url) {
  console.error('TURSO_DATABASE_URL is required');
  process.exit(2);
}

const client = createClient({ url, ...(authToken ? { authToken } : {}) });
const root = new URL('../apps/api/prisma/migrations', import.meta.url).pathname;
const dirs = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

await client.execute(
  'CREATE TABLE IF NOT EXISTS _app_migrations (name TEXT NOT NULL PRIMARY KEY, appliedAt TEXT NOT NULL)',
);

for (const dir of dirs) {
  const file = join(root, dir, 'migration.sql');
  if (!existsSync(file)) continue;
  const seen = await client.execute({
    sql: 'SELECT name FROM _app_migrations WHERE name = ?',
    args: [dir],
  });
  if (seen.rows.length > 0) {
    console.log(`skip ${dir}`);
    continue;
  }
  const sql = readFileSync(file, 'utf8');
  await client.executeMultiple(sql);
  await client.execute({
    sql: 'INSERT INTO _app_migrations (name, appliedAt) VALUES (?, ?)',
    args: [dir, new Date().toISOString()],
  });
  console.log(`applied ${dir}`);
}
client.close();
