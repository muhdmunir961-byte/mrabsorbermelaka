import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const probe = fileURLToPath(new URL('./env-probe.ts', import.meta.url));

async function probeWith(extra: Record<string, string>): Promise<string> {
  try {
    const { stdout, stderr } = await run('node', ['--import', 'tsx', probe], {
      env: {
        PATH: process.env.PATH,
        TURSO_DATABASE_URL: 'file:./prisma/dev.db',
        SESSION_SECRET: 'a-secret-that-is-long-enough-for-the-schema-32',
        FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
        FIELD_INDEX_KEY: 'an-index-key-that-is-at-least-32-characters',
        DOTENV_CONFIG_PATH: '/nonexistent/.env',
        ...extra,
      },
      timeout: 30_000,
    });
    return `${stdout}${stderr}`.trim();
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string };
    return `${failed.stdout ?? ''}${failed.stderr ?? ''}`.trim();
  }
}

describe('environment guards', () => {
  it('starts with a sane production configuration using a local file', async () => {
    const output = await probeWith({ NODE_ENV: 'production' });
    assert.match(output, /ENV_OK nodeEnv=production google=false trustProxy=false/);
  });

  it('refuses to start with the development session secret in production', async () => {
    const output = await probeWith({
      NODE_ENV: 'production',
      SESSION_SECRET: 'dev-only-not-a-real-secret-change-me-please-32+',
    });
    assert.match(output, /SESSION_SECRET still holds the development placeholder/);
  });

  it('refuses a remote Turso URL without an auth token in production', async () => {
    const output = await probeWith({
      NODE_ENV: 'production',
      TURSO_DATABASE_URL: 'libsql://example.turso.io',
    });
    assert.match(output, /TURSO_AUTH_TOKEN is required/);
  });

  it('refuses sync mode when the local database URL is not a file URL', async () => {
    const output = await probeWith({
      NODE_ENV: 'production',
      TURSO_DATABASE_URL: 'libsql://example.turso.io',
      TURSO_SYNC_URL: 'libsql://example.turso.io',
      TURSO_AUTH_TOKEN: 'token',
    });
    assert.match(output, /TURSO_DATABASE_URL must be a file: URL/);
  });

  it('accepts embedded replica sync configuration', async () => {
    const output = await probeWith({
      NODE_ENV: 'production',
      TURSO_DATABASE_URL: 'file:/tmp/app.db',
      TURSO_SYNC_URL: 'libsql://example.turso.io',
      TURSO_AUTH_TOKEN: 'token',
    });
    assert.match(output, /ENV_OK nodeEnv=production/);
  });
});
