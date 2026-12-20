#!/usr/bin/env node
/**
 * Mint a signed session cookie for Playwright tests without Google OAuth.
 * Usage: SESSION_SECRET=... node scripts/mint-e2e-session.mjs <employeeId> <role> <fullName>
 */
import { createHmac } from 'node:crypto';

const [employeeId, role, ...nameParts] = process.argv.slice(2);
const fullName = nameParts.join(' ');
const secret = process.env.SESSION_SECRET;
if (!employeeId || !role || !fullName || !secret) {
  console.error(
    'usage: SESSION_SECRET=... node scripts/mint-e2e-session.mjs <employeeId> <ROLE> "<Full Name>"',
  );
  process.exit(2);
}
const payload = {
  employeeId,
  role,
  fullName,
  expiresAt: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
};
const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
const signature = createHmac('sha256', secret).update(body).digest('base64url');
process.stdout.write(`${body}.${signature}`);
