/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { AppointmentInput, AppointmentStatusInput, AppointmentUpdateInput } from '@mr/shared';
import { currentUser, requireRole, OPERATIONS_ROLES } from '../../auth/guard.js';
import { parseInput } from '../../validate.js';
import {
  createAppointment,
  listAppointments,
  updateAppointment,
  updateAppointmentStatus,
  deleteAppointment,
} from './service.js';

const AppointmentIdParams = z.object({ appointmentId: z.uuid() }).strict();
const RangeQuery = z
  .object({
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export const appointmentRoutes: FastifyPluginAsync = async (app) => {
  app.get('/', async (request) => {
    const user = await currentUser(request);
    const { from, to } = parseInput(RangeQuery, request.query);
    return { items: await listAppointments(from, to, user) };
  });

  app.post('/', async (request, reply) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const input = parseInput(AppointmentInput, request.body);
    return reply.code(201).send(await createAppointment(user, input));
  });

  app.patch('/:appointmentId', async (request) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const { appointmentId } = parseInput(AppointmentIdParams, request.params);
    const input = parseInput(AppointmentUpdateInput, request.body);
    return updateAppointment(user, appointmentId, input);
  });

  app.delete('/:appointmentId', async (request) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const { appointmentId } = parseInput(AppointmentIdParams, request.params);
    return deleteAppointment(user, appointmentId);
  });

  app.patch('/:appointmentId/status', async (request) => {
    const user = await requireRole(request, OPERATIONS_ROLES);
    const { appointmentId } = parseInput(AppointmentIdParams, request.params);
    const input = parseInput(AppointmentStatusInput, request.body);
    return updateAppointmentStatus(user, appointmentId, input);
  });
};
