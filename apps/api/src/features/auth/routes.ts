/*
 * Fastify's plugin contract is Promise-based, so this registration is `async`
 * even though route declaration itself awaits nothing.
 */
/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { PinSetupInput } from '@mr/shared';
import { currentUser } from '../../auth/guard.js';
import { SESSION_COOKIE, encodeSession, sessionCookieOptions } from '../../auth/session.js';
import { buildGoogleAuthUrl, exchangeGoogleCode, requireGoogleConfig } from '../../auth/google.js';
import { env } from '../../env.js';
import { AppError } from '../../errors.js';
import { parseInput } from '../../validate.js';
import { loginWithGoogle, pinState, setClockPin, verifyAccountPin } from './service.js';

const STATE_COOKIE = 'mr_oauth_state';
const STATE_TTL_SECONDS = 10 * 60;

const OAuthState = z
  .object({
    state: z.string().min(16),
    nonce: z.string().min(8),
  })
  .strict();

const GoogleCallbackQuery = z
  .object({
    code: z.string().min(1).optional(),
    state: z.string().min(1).optional(),
    error: z.string().optional(),
  })
  .passthrough();

function loginRedirect(reply: FastifyReply, error?: string): FastifyReply {
  const base = env.APP_BASE_URL ?? '/';
  const url = new URL(base, 'http://local');
  url.searchParams.set('login', error ?? 'failed');
  url.searchParams.set('provider', 'google');
  const target = base.startsWith('http') ? url.toString() : `${url.pathname}${url.search}`;
  return reply.redirect(target);
}

export const authRoutes: FastifyPluginAsync = async (app) => {
  app.get(
    '/google/start',
    { config: { rateLimit: { max: 20, timeWindow: '5 minutes' } } },
    async (_request, reply) => {
      requireGoogleConfig();
      const state = randomBytes(32).toString('base64url');
      const nonce = randomBytes(16).toString('base64url');
      reply.setCookie(STATE_COOKIE, JSON.stringify({ state, nonce }), {
        httpOnly: true,
        ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
        sameSite: 'lax',
        secure: env.NODE_ENV === 'production',
        path: '/',
        signed: true,
        maxAge: STATE_TTL_SECONDS,
      });
      return reply.redirect(buildGoogleAuthUrl(state, nonce));
    },
  );

  app.get('/google/callback', async (request, reply) => {
    const query = parseInput(GoogleCallbackQuery, request.query);
    const rawCookie = request.cookies[STATE_COOKIE];
    const unsigned = rawCookie ? request.unsignCookie(rawCookie) : null;
    reply.clearCookie(STATE_COOKIE, { path: '/' });

    if (query.error || !query.code || !query.state) return loginRedirect(reply, 'cancelled');
    if (!unsigned?.valid) return loginRedirect(reply, 'state');

    let saved: z.infer<typeof OAuthState>;
    try {
      saved = OAuthState.parse(JSON.parse(unsigned.value));
    } catch {
      return loginRedirect(reply, 'state');
    }
    if (saved.state !== query.state) return loginRedirect(reply, 'state');

    try {
      const identity = await exchangeGoogleCode(query.code);
      if (!identity.nonce || identity.nonce !== saved.nonce) {
        return loginRedirect(reply, 'nonce');
      }
      const user = await loginWithGoogle(identity);
      const token = encodeSession({
        employeeId: user.employeeId,
        role: user.role,
        fullName: user.fullName,
      });
      reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions);
      const base = env.APP_BASE_URL ?? '/';
      return reply.redirect(base);
    } catch (error) {
      if (error instanceof AppError) return loginRedirect(reply, 'denied');
      request.log.error({ err: error }, 'google login callback failed');
      return loginRedirect(reply, 'failed');
    }
  });

  app.post('/logout', async (_request, reply) => {
    return reply.clearCookie(SESSION_COOKIE, { path: '/' }).code(204).send();
  });

  app.get('/me', async (request) => {
    const user = await currentUser(request);
    return { employeeId: user.employeeId, role: user.role, fullName: user.fullName };
  });

  /** Whether a clock-in PIN exists, so the UI can ask for one when it does not. */
  app.get('/pin', async (request) => {
    const user = await currentUser(request);
    return pinState(user);
  });

  app.post(
    '/pin/verify',
    { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      const user = await currentUser(request);
      const { pin } = parseInput(
        z.object({ pin: z.string().regex(/^\d{6}$/) }).strict(),
        request.body,
      );
      await verifyAccountPin(user, pin);
      return reply.code(204).send();
    },
  );

  /**
   * Registers the clock-in PIN. Rate limited because a 6-digit PIN is guessable
   * given unlimited attempts, and the current PIN is verified here when one exists.
   */
  app.post(
    '/pin',
    { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      const user = await currentUser(request);
      const input = parseInput(PinSetupInput, request.body);
      await setClockPin(user, input);
      return reply.code(204).send();
    },
  );
};
