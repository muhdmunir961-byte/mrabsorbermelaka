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
import { currentUser } from '../../auth/guard.js';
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
  updateJob,
} from './service.js';

const JobIdParams = z.object({ jobId: z.uuid() }).strict();
const BoardQuery = z.object({ branchCode: BranchCode.optional() }).strict();

export const jobRoutes: FastifyPluginAsync = async (app) => {
  app.get('/board', async (request) => {
    await currentUser(request);
    const { branchCode } = parseInput(BoardQuery, request.query);
    return getBoard(branchCode);
  });

  app.get('/', async (request) => {
    await currentUser(request);
    const { branchCode } = parseInput(BoardQuery, request.query);
    return { items: await listJobs(branchCode) };
  });

  app.get('/services', async (request) => {
    await currentUser(request);
    return { items: await listServiceTypes() };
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

  app.get('/commission/today', async (request) => {
    const user = await currentUser(request);
    return { commissionSen: await commissionToday(user) };
  });
};
