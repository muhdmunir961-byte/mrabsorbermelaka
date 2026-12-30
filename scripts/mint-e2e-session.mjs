#!/usr/bin/env node
/**
 * Mint a server-side session cookie for Playwright tests / admin verification
 * without Google OAuth. Inserts a real Session row in the database.
 *
 * Usage:
 *   SESSION_SECRET=... TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... \
 *   node scripts/mint-e2e-session.mjs <employeeId> <role> "<Full Name>"
 */
import { createHmac, createHash, randomUUID } from 'node:crypto';
import { createClient } from '@libsql/client';

const [employeeId, role, ...nameParts] = process.argv.slice(2);
const fullName = nameParts.join(' ');
const secret = process.env.SESSION_SECRET;
const url = process.env.TURSO_DATABASE_URL;
const authToken = process.env.TURSO_AUTH_TOKEN;
if (!employeeId || !role || !fullName || !secret || !url) {
  console.error(
    'usage: SESSION_SECRET=... TURSO_DATABASE_URL=... [TURSO_AUTH_TOKEN=...] node scripts/mint-e2e-session.mjs <employeeId> <ROLE> "<Full Name>"',
  );
  process.exit(2);
}

const sessionId = randomUUID();
const expiresAt = Math.floor(Date.now() / 1000) + 12 * 60 * 60;
const payload = { sessionId, employeeId, role, fullName, expiresAt };
const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
const signature = createHmac('sha256', secret).update(body).digest('base64url');
const token = `${body}.${signature}`;
const tokenHash = createHash('sha256').update(token).digest('hex');

const client = createClient({ url, ...(authToken ? { authToken } : {}) });
await client.execute({
  sql: 'INSERT INTO "Session" ("id","employeeId","tokenHash","expiresAt","lastSeenAt") VALUES (?,?,?,?,?)',
  args: [
    sessionId,
    employeeId,
    tokenHash,
    new Date(expiresAt * 1000).toISOString(),
    new Date().toISOString(),
  ],
});
client.close();
process.stdout.write(token);
