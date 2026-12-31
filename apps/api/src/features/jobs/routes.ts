/*
 * Fastify's plugin contract is Promise-based, so these registrations are `async`
 * even though route declaration itself awaits nothing. The rule is about
 * accidentally un-awaited work, which cannot happen here.
 */
/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  BranchCode,
  JobAssignInput,
  JobCreateInput,
  JobTransitionInput,
  JobUpdateInput,
} from '@mr/shared';
import { ADMIN_ROLES, currentUser, branchScope, requireRole } from '../../auth/guard.js';
import { parseInput } from '../../validate.js';
import {
  assignJob,
  commissionToday,
  createJob,
  getBoard,
  listCustomers,
  listJobs,
  listServiceTypes,
  transitionJob,
  updateServiceType,
  updateJob,
  createServiceType,
  deleteServiceType,
  deleteJob,
} from './service.js';

const JobIdParams = z.object({ jobId: z.uuid() }).strict();

async function branchCodesForIds(ids: string[]): Promise<string[]> {
  const { prisma } = await import('../../db.js');
  const rows = await prisma.branch.findMany({ where: { id: { in: ids } }, select: { code: true } });
  return rows.map((r) => r.code);
}
const BoardQuery = z.object({ branchCode: BranchCode.optional() }).strict();

export const jobRoutes: FastifyPluginAsync = async (app) => {
  app.get('/board', async (request) => {
    const user = await currentUser(request);
    const scope = await branchScope(user);
    const { branchCode } = parseInput(BoardQuery, request.query);
    if (scope.all) return getBoard(branchCode);
    const codes = await branchCodesForIds(scope.branchIds);
    const boards = await Promise.all(codes.map((code) => getBoard(code)));
    return {
      assigned: boards.flatMap((b) => b.assigned),
      inProgress: boards.flatMap((b) => b.inProgress),
      completed: boards.flatMap((b) => b.completed),
    };
  });

  app.get('/', async (request) => {
    const user = await currentUser(request);
    const scope = await branchScope(user);
    const { branchCode } = parseInput(BoardQuery, request.query);
    if (scope.all) return { items: await listJobs(branchCode) };
    const codes = await branchCodesForIds(scope.branchIds);
    const lists = await Promise.all(codes.map((code) => listJobs(code)));
    return { items: lists.flat() };
  });

  app.get('/services', async (request) => {
    await currentUser(request);
    return { items: await listServiceTypes() };
  });

  const ServiceTypeParams = z.object({ serviceTypeId: z.uuid() }).strict();
  const ServiceTypePatch = z
    .object({
      name: z.string().trim().min(2).max(120).optional(),
      defaultMinutes: z.int().min(5).max(600).optional(),
      defaultCommissionSen: z.int().min(0).max(10_000_000).optional(),
    })
    .strict();

  app.patch('/services/:serviceTypeId', async (request) => {
    const user = await requireRole(request, ADMIN_ROLES);
    const { serviceTypeId } = parseInput(ServiceTypeParams, request.params);
    const input = parseInput(ServiceTypePatch, request.body);
    return updateServiceType(user, serviceTypeId, input);
  });

  const ServiceTypeCreate = z
    .object({
      name: z.string().trim().min(2).max(120),
      defaultMinutes: z.int().min(5).max(600).optional(),
      defaultCommissionSen: z.int().min(0).max(10_000_000).optional(),
    })
    .strict();

  app.post('/services', async (request, reply) => {
    const user = await requireRole(request, ADMIN_ROLES);
    const input = parseInput(ServiceTypeCreate, request.body);
    return reply.code(201).send(await createServiceType(user, input));
  });

  app.delete('/services/:serviceTypeId', async (request) => {
    const user = await requireRole(request, ADMIN_ROLES);
    const { serviceTypeId } = parseInput(ServiceTypeParams, request.params);
    return deleteServiceType(user, serviceTypeId);
  });

  app.get('/customers', async (request) => {
    await currentUser(request);
    return { items: await listCustomers() };
  });

  app.post('/', async (request, reply) => {
    const user = await currentUser(request);
    const input = parseInput(JobCreateInput, request.body);
    return reply.code(201).send(await createJob(user, input));
  });

  app.patch('/:jobId', async (request) => {
    const user = await currentUser(request);
    const { jobId } = parseInput(JobIdParams, request.params);
    const input = parseInput(JobUpdateInput, request.body);
    return updateJob(user, jobId, input);
  });

  app.patch('/:jobId/assign', async (request) => {
    const user = await currentUser(request);
    const { jobId } = parseInput(JobIdParams, request.params);
    const input = parseInput(JobAssignInput, request.body);
    return assignJob(user, jobId, input);
  });

  app.post('/:jobId/transition', async (request, reply) => {
    const user = await currentUser(request);
    const { jobId } = parseInput(JobIdParams, request.params);
    const input = parseInput(JobTransitionInput, request.body);
    return reply.code(200).send(await transitionJob(user, jobId, input));
  });

  app.delete('/:jobId', async (request) => {
    const user = await requireRole(request, ADMIN_ROLES);
    const { jobId } = parseInput(JobIdParams, request.params);
    return deleteJob(user, jobId);
  });

  app.get('/commission/today', async (request) => {
    const user = await currentUser(request);
    return { commissionSen: await commissionToday(user) };
  });
};
