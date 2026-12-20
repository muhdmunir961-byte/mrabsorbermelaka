/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { ADMIN_ROLES, requireRole } from '../../auth/guard.js';
import { parseInput } from '../../validate.js';
import { listAuditEvents } from './service.js';

const AuditQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .strict();

export const auditRoutes: FastifyPluginAsync = async (app) => {
  app.get('/', async (request) => {
    await requireRole(request, ADMIN_ROLES);
    const { limit } = parseInput(AuditQuery, request.query);
    return { items: await listAuditEvents(limit) };
  });
};
