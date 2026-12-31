/*
 * Fastify's plugin contract is Promise-based, so this registration is `async`
 * even though route declaration itself awaits nothing.
 */
/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { PinSetupInput, Role } from '@mr/shared';
import { currentUser } from '../../auth/guard.js';
import {
  SESSION_COOKIE,
  clearSessionCookieOptions,
  createSession,
  revokeAllSessions,
  revokeSession,
  sessionCookieOptions,
} from '../../auth/session.js';
import { recordAudit } from '../audit/service.js';
import { buildGoogleAuthUrl, exchangeGoogleCode, requireGoogleConfig } from '../../auth/google.js';
import { env } from '../../env.js';
import { prisma } from '../../db.js';
import { AppError } from '../../errors.js';
import { parseInput } from '../../validate.js';
import {
  chooseRole,
  loginWithGoogle,
  pinState,
  roleChoiceState,
  setClockPin,
  verifyAccountPin,
} from './service.js';

const STATE_COOKIE = 'mr_oauth_state';
const STATE_TTL_SECONDS = 10 * 60;

const OAuthState = z
  .object({
    state: z.string().min(16),
    nonce: z.string().min(8),
    mode: z.enum(['employee', 'customer']).optional(),
    next: z.string().max(200).optional(),
    invite: z.string().max(120).optional(),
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
    async (request, reply) => {
      requireGoogleConfig();
      const state = randomBytes(32).toString('base64url');
      const nonce = randomBytes(16).toString('base64url');
      const query = (request.query ?? {}) as { mode?: string; next?: string; invite?: string };
      const mode = query.mode === 'customer' ? 'customer' : 'employee';
      const next = typeof query.next === 'string' ? query.next : undefined;
      const invite = typeof query.invite === 'string' ? query.invite.slice(0, 120) : undefined;
      reply.setCookie(STATE_COOKIE, JSON.stringify({ state, nonce, mode, next, invite }), {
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
    reply.clearCookie(STATE_COOKIE, {
      path: '/',
      ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
    });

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
      // Customer portal login: any verified Google account becomes a CustomerAccount.
      if (saved.mode === 'customer') {
        const customer = await prisma.customerAccount.upsert({
          where: { email: identity.email },
          update: {
            ...(identity.name ? { name: identity.name } : {}),
            googleSub: identity.sub,
          },
          create: { email: identity.email, name: identity.name, googleSub: identity.sub },
        });
        const { createHmac } = await import('node:crypto');
        const body = Buffer.from(
          JSON.stringify({
            customerId: customer.id,
            email: identity.email,
            exp: Date.now() + 12 * 3600_000,
          }),
        ).toString('base64url');
        const sig = createHmac('sha256', env.SESSION_SECRET).update(body).digest('base64url');
        reply.setCookie('mr_customer', `${body}.${sig}`, {
          httpOnly: true,
          ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
          sameSite: 'lax',
          secure: env.NODE_ENV === 'production',
          path: '/',
          maxAge: 12 * 3600,
        });
        const base = env.APP_BASE_URL ?? '/';
        const target = new URL(base.startsWith('http') ? base : 'http://local', 'http://local');
        target.searchParams.set('review', '1');
        if (saved.next)
          target.searchParams.set('branch', saved.next.replace(/[^A-Z_]/gi, '').toUpperCase());
        return reply.redirect(
          base.startsWith('http') ? target.toString() : `${target.pathname}${target.search}`,
        );
      }
      const user = await loginWithGoogle(identity, saved.invite ?? null);
      const token = await createSession(
        { employeeId: user.employeeId, role: user.role, fullName: user.fullName },
        { ip: request.ip, userAgent: request.headers['user-agent'] },
      );
      reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions);
      const base = env.APP_BASE_URL ?? '/';
      const nextPath = saved.next && /^\/(?!\/)/.test(saved.next) ? saved.next : null;
      if (nextPath && base.startsWith('http')) {
        return reply.redirect(new URL(nextPath, base).toString());
      }
      return reply.redirect(base);
    } catch (error) {
      if (error instanceof AppError) return loginRedirect(reply, 'denied');
      request.log.error({ err: error }, 'google login callback failed');
      return loginRedirect(reply, 'failed');
    }
  });

  app.post('/logout', async (request, reply) => {
    const raw = request.cookies[SESSION_COOKIE];
    if (raw) {
      // Best-effort: decode the signed payload so the server row is revoked even
      // if the cookie is already expired. A failed decode simply clears cookie.
      try {
        const { decodeSession } = await import('../../auth/session.js');
        const decoded = decodeSession(raw);
        if (decoded) {
          await revokeSession(decoded.sessionId);
          await recordAudit({
            actor: { employeeId: decoded.employeeId, fullName: decoded.fullName },
            action: 'LOGOUT',
            entityType: 'Session',
            entityId: decoded.sessionId,
          });
        }
      } catch {
        // ignore malformed token
      }
    }
    return reply
      .clearCookie(SESSION_COOKIE, clearSessionCookieOptions)
      .header('clear-site-data', '"cache", "storage"')
      .code(204)
      .send();
  });

  app.post('/logout-all', async (request, reply) => {
    const user = await currentUser(request);
    const count = await revokeAllSessions(user.employeeId);
    await recordAudit({
      actor: user,
      action: 'LOGOUT_ALL',
      entityType: 'Session',
      entityId: user.employeeId,
      metadata: { revoked: count },
    });
    return reply
      .clearCookie(SESSION_COOKIE, clearSessionCookieOptions)
      .header('clear-site-data', '"cache", "storage"')
      .code(204)
      .send();
  });

  app.get('/sessions', async (request) => {
    const user = await currentUser(request);
    const { prisma } = await import('../../db.js');
    const rows = await prisma.session.findMany({
      where: { employeeId: user.employeeId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastSeenAt: 'desc' },
      select: { id: true, createdAt: true, lastSeenAt: true, expiresAt: true, userAgent: true },
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        current: r.id === user.sessionId,
        createdAt: r.createdAt.toISOString(),
        lastSeenAt: r.lastSeenAt.toISOString(),
        expiresAt: r.expiresAt.toISOString(),
        device: r.userAgent ?? 'Peranti',
      })),
    };
  });

  app.delete('/sessions/:sessionId', async (request, reply) => {
    const user = await currentUser(request);
    const { sessionId } = parseInput(z.object({ sessionId: z.uuid() }).strict(), request.params);
    const { prisma } = await import('../../db.js');
    const row = await prisma.session.findUnique({ where: { id: sessionId } });
    if (!row || row.employeeId !== user.employeeId) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Sesi tidak dijumpai' } });
    }
    await revokeSession(sessionId);
    if (sessionId === user.sessionId) {
      reply.clearCookie(SESSION_COOKIE, clearSessionCookieOptions);
    }
    return reply.code(204).send();
  });

  app.get('/me', async (request) => {
    const user = await currentUser(request);
    const row = await prisma.employee.findUnique({
      where: { id: user.employeeId },
      select: { avatarUrl: true, email: true, branch: { select: { code: true } } },
    });
    const roleState = await roleChoiceState(user);
    return {
      employeeId: user.employeeId,
      role: user.role,
      fullName: user.fullName,
      email: row?.email ?? null,
      branchCode: row?.branch?.code ?? user.branchCode ?? null,
      avatarUrl: row?.avatarUrl ?? null,
      needsRole: roleState.needsRole,
      roleChoices: roleState.roleChoices,
    };
  });

  /** Self-select the role offered by the invite link (once only). */
  app.post('/role', async (request, reply) => {
    const user = await currentUser(request);
    const { role } = parseInput(
      z.object({ role: z.string().min(2).max(20) }).strict(),
      request.body,
    );
    const result = await chooseRole(user, role);
    // The role lives in the signed session token, so rotate it after the change.
    const token = await createSession(
      { employeeId: user.employeeId, role: Role.parse(result.role), fullName: user.fullName },
      { ip: request.ip, userAgent: request.headers['user-agent'] },
    );
    await revokeSession(user.sessionId);
    reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions);
    return reply.code(200).send({ role: result.role });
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
      // A PIN change logs out every other device; the current session stays.
      await revokeAllSessions(user.employeeId, user.sessionId);
      return reply.code(204).send();
    },
  );
};
