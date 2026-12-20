import { test as setup } from '@playwright/test';

export const STAFF_STATE = 'tests/.auth/staff.json';

const WEB_URL = process.env.WEB_URL ?? 'http://127.0.0.1:5173';

/**
 * Google OAuth cannot be driven in CI without a real Google account. The test
 * runner therefore accepts a pre-minted session token from the environment
 * (created with the same SESSION_SECRET the API uses) and stores it as the
 * Playwright storage state. Without it the browser projects stay skipped.
 */
setup('authenticate as staff via test session', async ({ browser }) => {
  const token = process.env.E2E_SESSION_TOKEN;
  if (!token) {
    setup.skip(true, 'Set E2E_SESSION_TOKEN to run browser tests without Google OAuth');
    return;
  }
  const context = await browser.newContext();
  await context.addCookies([
    {
      name: 'mr_session',
      value: token,
      url: WEB_URL,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
  await context.storageState({ path: STAFF_STATE });
  await context.close();
});
