/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { currentUser } from '../../auth/guard.js';
import { prisma } from '../../db.js';

export const branchRoutes: FastifyPluginAsync = async (app) => {
  app.get('/', async (request) => {
    await currentUser(request);
    const rows = await prisma.branch.findMany({
      select: { id: true, code: true, name: true, geofenceRadiusM: true },
      orderBy: { code: 'asc' },
    });
    return { items: rows };
  });
};
