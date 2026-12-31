/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { ADMIN_ROLES, requireRole } from '../../auth/guard.js';
import { parseInput } from '../../validate.js';
import {
  createInviteLink,
  getPublicInvite,
  listInviteLinks,
  revokeInviteLink,
} from './service.js';

const LinkIdParams = z.object({ id: z.uuid() }).strict();
const TokenParams = z.object({ token: z.string().min(4).max(120) }).strict();

const CreateInput = z
  .object({
    label: z.string().trim().max(80).optional(),
    roleChoices: z.array(z.string()).max(5).optional(),
    branchCode: z.string().trim().max(40).optional(),
    maxUses: z.int().min(1).max(50).optional(),
    days: z.int().min(1).max(60).optional(),
  })
  .strict();

export const inviteRoutes: FastifyPluginAsync = async (app) => {
  app.get('/', async (request) => {
    const user = await requireRole(request, ADMIN_ROLES);
    return { items: await listInviteLinks(user) };
  });

  app.post(
    '/',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
    async (request, reply) => {
      const user = await requireRole(request, ADMIN_ROLES);
      const input = parseInput(CreateInput, request.body);
      const created = await createInviteLink(user, input);
      return reply.code(201).send(created);
    },
  );

  app.delete('/:id', async (request) => {
    const user = await requireRole(request, ADMIN_ROLES);
    const { id } = parseInput(LinkIdParams, request.params);
    return revokeInviteLink(user, id);
  });

  /** Public: the join page reads what the link allows before any sign-in. */
  app.get(
    '/public/:token',
    { config: { rateLimit: { max: 40, timeWindow: '1 minute' } } },
    async (request) => {
      const { token } = parseInput(TokenParams, request.params);
      return getPublicInvite(token);
    },
  );
};

