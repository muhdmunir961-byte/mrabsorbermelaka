/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { ALL_BRANCH_ROLES, currentUser } from '../../auth/guard.js';
import { parseInput } from '../../validate.js';
import { prisma } from '../../db.js';
import { recordAudit } from '../audit/service.js';

const BranchUpdateInput = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    geofenceRadiusM: z.int().min(30).max(2000).optional(),
    shiftStart: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    shiftEnd: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
  })
  .strict();

const BranchCodeParams = z.object({ code: z.string().min(2).max(40) }).strict();

const SHIFT_KEYS = (code: string) => [`shift.${code}.start`, `shift.${code}.end`];

export const branchRoutes: FastifyPluginAsync = async (app) => {
  app.get('/', async (request) => {
    const user = await currentUser(request);
    const [rows, settings] = await Promise.all([
      prisma.branch.findMany({
        select: {
          id: true,
          code: true,
          name: true,
          geofenceRadiusM: true,
          latitude: true,
          longitude: true,
        },
        orderBy: { code: 'asc' },
      }),
      prisma.appSetting.findMany({ where: { key: { startsWith: 'shift.' } } }),
    ]);
    const map = new Map(settings.map((row) => [row.key, row.value]));
    const isAdmin = ALL_BRANCH_ROLES.includes(user.role);
    const tokens = new Map<string, string>();
    if (isAdmin) {
      const withTokens = await prisma.branch.findMany({
        select: { id: true, code: true, counterToken: true },
      });
      for (const row of withTokens) {
        let token = row.counterToken;
        if (!token) {
          token = `MRC-${randomBytes(10).toString('hex').toUpperCase()}`;
          await prisma.branch.update({ where: { id: row.id }, data: { counterToken: token } });
        }
        tokens.set(row.code, token);
      }
    }
    return {
      items: rows.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        latitude: Number(row.latitude),
        longitude: Number(row.longitude),
        geofenceRadiusM: row.geofenceRadiusM,
        shiftStart: map.get(SHIFT_KEYS(row.code)[0] ?? '') ?? '08:30',
        shiftEnd: map.get(SHIFT_KEYS(row.code)[1] ?? '') ?? '18:30',
        ...(isAdmin ? { counterToken: tokens.get(row.code) ?? null } : {}),
      })),
    };
  });

  // Rotate the counter rating QR token for a branch (old printed QR stops working).
  app.post('/:code/counter-token', async (request) => {
    const user = await currentUser(request);
    if (!ALL_BRANCH_ROLES.includes(user.role)) {
      throw Object.assign(new Error('Hanya Owner/Admin boleh jana QR kaunter'), {
        statusCode: 403,
      });
    }
    const { code } = parseInput(BranchCodeParams, request.params);
    const branch = await prisma.branch.findUnique({ where: { code } });
    if (!branch) throw Object.assign(new Error('Cawangan tidak dijumpai'), { statusCode: 404 });
    const token = `MRC-${randomBytes(10).toString('hex').toUpperCase()}`;
    await prisma.branch.update({ where: { id: branch.id }, data: { counterToken: token } });
    await recordAudit({
      actor: user,
      action: 'COUNTER_TOKEN_ROTATED',
      entityType: 'Branch',
      entityId: branch.id,
      metadata: { code },
    });
    return { code, counterToken: token };
  });

  // Branch location, geofence and shift hours: owner/admin only.
  app.patch('/:code', async (request) => {
    const user = await currentUser(request);
    if (!['OWNER', 'PRODUCER', 'ADMIN_HR'].includes(user.role)) {
      throw Object.assign(new Error('Hanya Owner/Admin boleh ubah cawangan'), { statusCode: 403 });
    }
    const { code } = parseInput(BranchCodeParams, request.params);
    const input = parseInput(BranchUpdateInput, request.body);
    const branch = await prisma.branch.findUnique({ where: { code } });
    if (!branch) throw Object.assign(new Error('Cawangan tidak dijumpai'), { statusCode: 404 });
    if (
      input.name !== undefined ||
      input.latitude !== undefined ||
      input.longitude !== undefined ||
      input.geofenceRadiusM !== undefined
    ) {
      await prisma.branch.update({
        where: { code },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.latitude !== undefined ? { latitude: input.latitude } : {}),
          ...(input.longitude !== undefined ? { longitude: input.longitude } : {}),
          ...(input.geofenceRadiusM !== undefined
            ? { geofenceRadiusM: input.geofenceRadiusM }
            : {}),
        },
      });
    }
    for (const [index, value] of [input.shiftStart, input.shiftEnd].entries()) {
      if (value === undefined) continue;
      const key = SHIFT_KEYS(code)[index] ?? '';
      await prisma.appSetting.upsert({
        where: { key },
        update: { value },
        create: { key, value },
      });
    }
    await recordAudit({
      actor: user,
      action: 'BRANCH_UPDATED',
      entityType: 'Branch',
      entityId: branch.id,
      metadata: { code, ...input },
    });
    return { ok: true };
  });
};
