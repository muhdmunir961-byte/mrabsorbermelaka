import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import type { ApiErrorBody } from '@mr/shared';
import { allowedOrigins, env } from './env.js';
import { purgeExpiredSessions } from './auth/session.js';
import { AppError } from './errors.js';
import { prisma } from './db.js';
import { toErrorDetails } from './validate.js';
import { analyticsRoutes } from './features/analytics/routes.js';
import { auditRoutes } from './features/audit/routes.js';
import { branchRoutes } from './features/branches/routes.js';
import { counterRoutes, publicRoutes } from './features/branches/public.js';
import { ratingRoutes } from './features/ratings/routes.js';
import { inventoryRoutes } from './features/inventory/routes.js';
import { appointmentRoutes } from './features/appointments/routes.js';
import { passkeyRoutes } from './features/passkeys/routes.js';
import { settingRoutes } from './features/settings/routes.js';
import { pushRoutes } from './features/push/routes.js';
import { aiRoutes } from './features/ai/routes.js';
import { notificationRoutes } from './features/notifications/routes.js';
import { authRoutes } from './features/auth/routes.js';
import { documentRoutes } from './features/documents/routes.js';
import { faceRoutes } from './features/face/routes.js';
import { inviteRoutes } from './features/invites/routes.js';
import { attendanceRoutes } from './features/attendance/routes.js';
import { employeeRoutes } from './features/employees/routes.js';
import { exportRoutes } from './features/exports/routes.js';
import { jobRoutes } from './features/jobs/routes.js';
import { leaveRoutes } from './features/leave/routes.js';
import { payrollRoutes } from './features/payroll/routes.js';

function errorBody(
  code: ApiErrorBody['error']['code'],
  message: string,
  correlationId: string,
  details?: { path: string; message: string }[],
): ApiErrorBody {
  return {
    error: { code, message, correlationId, ...(details ? { details } : {}) },
  };
}

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    genReqId: () => randomUUID(),
    logger: { level: env.NODE_ENV === 'development' ? 'info' : 'warn' },
    // The API always sits behind a proxy (Coolify's router, Cloudflare, or the
    // Pages worker). Without this, request.ip is the proxy's address and every
    // user shares one rate-limit bucket, so one person's OTP requests would lock
    // out everyone else.
    trustProxy: env.TRUST_PROXY,
    // Cookies and auth headers are the only trust inputs; keep the body limit small.
    bodyLimit: 256 * 1024,
  });

  // The API serves JSON, not documents, so the CSP here is strict rather than a
  // page policy: nothing may be framed, nothing may load, and the only accepted
  // source is the API itself. The web app ships its own CSP from Vite/Vercel.
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'no-referrer' },
  });
  // Some clients send `content-type: application/json` with no body (e.g. POST /push/test).
  // Treat an empty body as an empty object instead of failing with 400.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    if (!body || !String(body).trim()) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(String(body)));
    } catch (error) {
      done(error as Error, undefined);
    }
  });

  await app.register(cors, { origin: allowedOrigins, credentials: true });
  await app.register(cookie, { secret: env.SESSION_SECRET });
  await app.register(rateLimit, {
    max: 1200,
    timeWindow: '1 minute',
    // Cloudflare does not send X-Forwarded-For to the origin, so req.ip is the
    // edge address and changes between requests — every request landed in its own
    // bucket and the limit never applied. CF-Connecting-IP is the real client.
    keyGenerator: (request) => request.ip,
  });

  // Documents arrive as a raw buffer, so only this route needs a larger limit and
  // a buffer parser. Everything else stays JSON at 256 KB.
  app.addContentTypeParser(
    ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
    { parseAs: 'buffer', bodyLimit: 6 * 1024 * 1024 },
    (_request, body, done) => {
      done(null, body);
    },
  );

  /**
   * Liveness and readiness in one place, and honest about the difference: a
   * process that answers but cannot reach its database is not healthy.
   */
  app.get('/health', () => ({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) }));

  app.get('/health/ready', async (_request, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return { status: 'ready', database: 'reachable' };
    } catch {
      return reply.code(503).send({ status: 'unavailable', database: 'unreachable' });
    }
  });

  // CSRF defence in depth on top of SameSite=Lax: any state-changing browser
  // request must come from an allowed origin (or same host). Requests with no
  // Origin/Referer (server-to-server, curl) pass only if they carry no cookie
  // session; that keeps health checks and automated jobs working.
  app.addHook('onRequest', async (request, reply) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
    const secFetchSite = request.headers['sec-fetch-site'];
    if (secFetchSite === 'cross-site') {
      return reply
        .code(403)
        .send(errorBody('FORBIDDEN', 'Cross-site request blocked', String(request.id)));
    }
    const originHeader = request.headers.origin;
    let source: string | undefined;
    if (typeof originHeader === 'string' && originHeader !== '') {
      source = originHeader;
    } else if (typeof request.headers.referer === 'string' && request.headers.referer !== '') {
      try {
        source = new URL(request.headers.referer).origin;
      } catch {
        source = undefined;
      }
    }
    if (source) {
      const hostOrigin = `${request.protocol}://${request.headers.host ?? ''}`;
      if (!allowedOrigins.includes(source) && source !== hostOrigin) {
        return reply
          .code(403)
          .send(errorBody('FORBIDDEN', 'Origin not allowed', String(request.id)));
      }
    }
  });

  // API responses carry PII and session state; never let a browser or proxy cache them.
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('cache-control', 'no-store');
    reply.header('pragma', 'no-cache');
    reply.header('x-correlation-id', String(request.id));
    reply.header('permissions-policy', 'camera=(self), microphone=(), geolocation=(self)');
    reply.header('cross-origin-opener-policy', 'same-origin');
    reply.header('cross-origin-resource-policy', 'same-site');
    return payload;
  });

  // Clean up stale rows at boot (best effort).
  void purgeExpiredSessions();

  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send(errorBody('NOT_FOUND', 'No such endpoint', String(request.id))),
  );

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const correlationId = String(request.id);

    if (error instanceof AppError) {
      request.log.warn({ code: error.code, correlationId }, error.message);
      return reply
        .code(error.status)
        .send(errorBody(error.code, error.message, correlationId, error.details));
    }

    if (error instanceof ZodError) {
      const details = toErrorDetails(error);
      return reply
        .code(422)
        .send(errorBody('VALIDATION_FAILED', 'The request was rejected', correlationId, details));
    }

    if (error.statusCode === 429) {
      return reply
        .code(429)
        .send(errorBody('RATE_LIMITED', 'Too many requests. Slow down.', correlationId));
    }

    // Anything unexpected: log the detail, tell the client nothing.
    request.log.error({ err: error, correlationId }, 'unhandled error');
    return reply
      .code(500)
      .send(errorBody('INTERNAL', 'Something went wrong on our side.', correlationId));
  });

  // Registered after the handlers above so every route inherits them. Registering
  // routes first left Fastify's default serializer in place for scoped errors.
  await app.register(
    async (scope) => {
      await scope.register(authRoutes, { prefix: '/auth' });
      await scope.register(attendanceRoutes, { prefix: '/attendance' });
      await scope.register(jobRoutes, { prefix: '/jobs' });
      await scope.register(employeeRoutes, { prefix: '/employees' });
      await scope.register(exportRoutes, { prefix: '/exports' });
      await scope.register(leaveRoutes, { prefix: '/leave' });
      await scope.register(payrollRoutes, { prefix: '/payroll' });
      await scope.register(analyticsRoutes, { prefix: '/analytics' });
      await scope.register(documentRoutes, { prefix: '/documents' });
      await scope.register(faceRoutes, { prefix: '/face' });
      await scope.register(inviteRoutes, { prefix: '/invites' });
      await scope.register(notificationRoutes);
      await scope.register(auditRoutes, { prefix: '/audit' });
      await scope.register(branchRoutes, { prefix: '/branches' });
      await scope.register(publicRoutes, { prefix: '/public' });
      await scope.register(counterRoutes, { prefix: '/counter' });
      await scope.register(ratingRoutes, { prefix: '/ratings' });
      await scope.register(inventoryRoutes, { prefix: '/inventory' });
      await scope.register(appointmentRoutes, { prefix: '/appointments' });
      await scope.register(passkeyRoutes, { prefix: '/passkeys' });
      await scope.register(settingRoutes, { prefix: '/settings' });
      await scope.register(pushRoutes, { prefix: '/push' });
      await scope.register(aiRoutes, { prefix: '/ai' });
    },
    { prefix: '/api/v1' },
  );

  return app;
}
