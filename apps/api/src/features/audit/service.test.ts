import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Static contract checks keep the shared Zod vocabulary and Prisma schema aligned
// even without a database connection.
const schema = readFileSync(new URL('../../../prisma/schema.prisma', import.meta.url), 'utf8');

describe('audit and notification schema contract', () => {
  it('keeps the AuditEvent table and indexes in the Prisma schema', () => {
    assert.match(schema, /model AuditEvent/);
    assert.match(schema, /@@index\(\[createdAt\]\)/);
  });

  it('keeps employee email and googleSub unique', () => {
    assert.match(schema, /email\s+String\?\s+@unique/);
    assert.match(schema, /googleSub\s+String\?\s+@unique/);
  });

  it('has no Telegram login tables left', () => {
    assert.doesNotMatch(schema, /TelegramLoginRequest|TelegramLinkToken|telegramUserId/);
  });
});
