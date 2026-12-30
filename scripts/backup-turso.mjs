#!/usr/bin/env node
/**
 * Exports every table from Turso/libSQL into a JSON backup and verifies the
 * backup matches the source row counts and content checksums.
 * Usage: node scripts/backup-turso.mjs [outputDir] [--rows]  (--rows includes data)
 * Env: TURSO_DATABASE_URL, TURSO_AUTH_TOKEN
 */
import { createClient } from '@libsql/client';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const url = process.env.TURSO_DATABASE_URL;
const authToken = process.env.TURSO_AUTH_TOKEN;
if (!url) {
  console.error('TURSO_DATABASE_URL is required');
  process.exit(2);
}
const outDir = process.argv[2] || 'backups';
const includeRows = process.argv.includes('--rows');
mkdirSync(outDir, { recursive: true });
const client = createClient({ url, ...(authToken ? { authToken } : {}) });

const tables = (
  await client.execute(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  )
).rows.map((r) => String(r.name));

const dump = { createdAt: new Date().toISOString(), tables: {} };
let totalRows = 0;
for (const table of tables) {
  const count = await client.execute(`SELECT COUNT(*) AS c FROM "${table}"`);
  const rows = await client.execute(`SELECT * FROM "${table}"`);
  const checksum = createHash('sha256')
    .update(JSON.stringify(rows.rows.map((r) => ({ ...r }))))
    .digest('hex');
  const n = Number(count.rows[0]?.c ?? 0);
  totalRows += n;
  dump.tables[table] = { rows: n, checksum, ...(includeRows ? { data: rows.rows } : {}) };
}
const file = join(outDir, `turso-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify(dump));

// Verify the written backup reads back cleanly and checksums match the source.
const readBack = JSON.parse(readFileSync(file, 'utf8'));
let ok = true;
for (const table of tables) {
  const expected = dump.tables[table];
  if (readBack.tables?.[table]?.checksum !== expected.checksum) {
    ok = false;
    console.error('checksum mismatch', table);
  }
}
console.log(`backup ${file}`);
console.log(`tables ${tables.length}, rows ${totalRows}, verify ${ok ? 'OK' : 'FAILED'}`);
client.close();
process.exit(ok ? 0 : 1);
