/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { Role } from '@mr/shared';
import { currentUser } from '../../auth/guard.js';
import { SESSION_COOKIE, createSession, revokeAllSessions, sessionCookieOptions } from '../../auth/session.js';
import { parseInput } from '../../validate.js';
import { PasskeyAuthVerifyInput, PasskeyRegisterVerifyInput } from '@mr/shared';
import {
  beginLogin,
  beginRegistration,
  beginUnlock,
  listPasskeys,
  removePasskey,
  verifyLogin,
  verifyRegistration,
  verifyUnlock,
} from './service.js';

const PasskeyIdParams = z.object({ passkeyId: z.uuid() }).strict();

export const passkeyRoutes: FastifyPluginAsync = async (app) => {
  app.get('/', async (request) => {
    const user = await currentUser(request);
    return { items: await listPasskeys(user) };
  });

  app.post('/register/options', async (request) => {
    const user = await currentUser(request);
    return beginRegistration(user);
  });

  app.post('/register/verify', async (request) => {
    const user = await currentUser(request);
    const input = parseInput(PasskeyRegisterVerifyInput, request.body);
    return verifyRegistration(user, input.response, input.deviceName);
  });

  app.delete('/:passkeyId', async (request) => {
    const user = await currentUser(request);
    const { passkeyId } = parseInput(PasskeyIdParams, request.params);
    return removePasskey(user, passkeyId);
  });

  app.post(
    '/login/options',
    { config: { rateLimit: { max: 30, timeWindow: '5 minutes' } } },
    async (request) => {
      const body = (request.body ?? {}) as { credentialId?: unknown };
      const credentialId =
        typeof body.credentialId === 'string' && body.credentialId.length <= 1024
          ? body.credentialId
          : undefined;
      return beginLogin(credentialId);
    },
  );

  app.post(
    '/login/verify',
    { config: { rateLimit: { max: 30, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      const input = parseInput(PasskeyAuthVerifyInput, request.body);
      const employee = await verifyLogin(input.response);
      const role = Role.safeParse(employee.role);
      if (!role.success) throw new Error('invalid role');
      const token = await createSession(
        {
          employeeId: employee.employeeId,
          role: role.data,
          fullName: employee.fullName,
        },
        { ip: request.ip, userAgent: request.headers['user-agent'] },
      );
      reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions);
      return { employeeId: employee.employeeId, role: role.data, fullName: employee.fullName };
    },
  );

  app.post('/unlock/options', async (request) => {
    const user = await currentUser(request);
    return beginUnlock(user);
  });

  app.post('/unlock/verify', async (request, reply) => {
    const user = await currentUser(request);
    const input = parseInput(PasskeyAuthVerifyInput, request.body);
    await verifyUnlock(user, input.response);
    return reply.code(204).send();
  });

  app.delete('/sessions', async (request, reply) => {
    const user = await currentUser(request);
    await revokeAllSessions(user.employeeId, user.sessionId);
    return reply.code(200).send({ revoked: true });
  });
};
