/*
 * Fastify's plugin contract is Promise-based, so this registration is `async`
 * even though route declaration itself awaits nothing.
 */
/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  BranchCode,
  EmployeeCreateInput,
  EmployeeDirectoryQuery,
  EmployeeProfileUpdate,
  EmployeeRenameInput,
  EmploymentStatusInput,
  EmployeeAdminUpdateInput,
} from '@mr/shared';
import { ADMIN_ROLES, currentUser, requireRole } from '../../auth/guard.js';
import { parseInput } from '../../validate.js';
import {
  changeEmploymentStatus,
  createEmployee,
  importEmployees,
  getProfile,
  listDirectory,
  renameEmployee,
  updateEmployeeEmail,
  updateEmployeeProfile,
  updateEmployeeAdmin,
} from './service.js';

const EmployeeIdParams = z.object({ employeeId: z.uuid() }).strict();
const EmployeeEmailInput = z.object({ email: z.email().max(254) }).strict();

export const employeeRoutes: FastifyPluginAsync = async (app) => {
  app.get('/', async (request) => {
    await requireRole(request, ADMIN_ROLES);
    const query = parseInput(EmployeeDirectoryQuery, request.query);
    return listDirectory(query);
  });

  app.post('/', async (request, reply) => {
    const actor = await requireRole(request, ADMIN_ROLES);
    const input = parseInput(EmployeeCreateInput, request.body);
    const created = await createEmployee(actor, {
      ...input,
      email: input.email ? input.email.toLowerCase() : null,
    });
    return reply.code(201).send(created);
  });

  const EmployeeImportRow = z
    .object({
      fullName: z.string().max(120).optional(),
      email: z.string().max(160).optional().nullable(),
      phone: z.string().max(30).optional(),
      role: z.enum(['STAFF', 'ADMIN_HR', 'OWNER', 'PRODUCER']).optional(),
      branchCode: BranchCode.optional(),
    })
    .strict();
  const EmployeeImportInput = z
    .object({ rows: z.array(EmployeeImportRow).min(1).max(500) })
    .strict();

  app.post('/import', async (request, reply) => {
    const actor = await requireRole(request, ADMIN_ROLES);
    const input = parseInput(EmployeeImportInput, request.body);
    const result = await importEmployees(actor, input.rows);
    return reply.code(200).send(result);
  });

  app.get('/:employeeId', async (request) => {
    const user = await currentUser(request);
    const { employeeId } = parseInput(EmployeeIdParams, request.params);
    return getProfile(user, employeeId);
  });

  app.patch('/:employeeId/admin', async (request) => {
    const actor = await requireRole(request, ADMIN_ROLES);
    const { employeeId } = parseInput(EmployeeIdParams, request.params);
    const input = parseInput(EmployeeAdminUpdateInput, request.body);
    return updateEmployeeAdmin(actor, employeeId, input);
  });

  app.patch('/:employeeId/status', async (request) => {
    const approver = await requireRole(request, ADMIN_ROLES);
    const { employeeId } = parseInput(EmployeeIdParams, request.params);
    const input = parseInput(EmploymentStatusInput, request.body);
    return changeEmploymentStatus(approver, employeeId, input);
  });

  app.patch('/:employeeId/name', async (request) => {
    const actor = await requireRole(request, ADMIN_ROLES);
    const { employeeId } = parseInput(EmployeeIdParams, request.params);
    const { fullName } = parseInput(EmployeeRenameInput, request.body);
    return renameEmployee(actor, employeeId, fullName);
  });

  app.patch('/:employeeId', async (request) => {
    const actor = await requireRole(request, ADMIN_ROLES);
    const { employeeId } = parseInput(EmployeeIdParams, request.params);
    const input = parseInput(EmployeeProfileUpdate, request.body);
    return updateEmployeeProfile(actor, employeeId, input);
  });

  app.patch('/:employeeId/email', async (request) => {
    const actor = await requireRole(request, ADMIN_ROLES);
    const { employeeId } = parseInput(EmployeeIdParams, request.params);
    const { email } = parseInput(EmployeeEmailInput, request.body);
    return updateEmployeeEmail(actor, employeeId, email);
  });
};
