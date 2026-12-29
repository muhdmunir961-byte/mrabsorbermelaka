/*
 * Fastify's plugin contract is Promise-based, so this registration is `async`
 * even though route declaration itself awaits nothing.
 */
/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { ClockInInput, ManualAttendanceInput } from '@mr/shared';
import { currentUser } from '../../auth/guard.js';
import { BranchCode } from '@mr/shared';
import { z } from 'zod';
import { parseInput } from '../../validate.js';
import {
  attendanceRecords,
  clearEmployeeDevice,
  clockIn,
  clockOut,
  clockToggle,
  myClockContext,
  myRecordToday,
  recordManualAttendance,
  todaySummary,
} from './service.js';

export const attendanceRoutes: FastifyPluginAsync = async (app) => {
  app.post('/clock-in', { bodyLimit: 4_500_000 }, async (request, reply) => {
    const user = await currentUser(request);
    const input = parseInput(ClockInInput, request.body);
    const record = await clockIn(user, input);
    return reply.code(201).send(record);
  });

  // One-tap attendance: opens a record when none is open, closes it when one is.
  app.post('/toggle', { bodyLimit: 4_500_000 }, async (request, reply) => {
    const user = await currentUser(request);
    const input = parseInput(ClockInInput, request.body);
    return reply.code(200).send(await clockToggle(user, input));
  });

  app.post('/device/reset/:employeeId', async (request) => {
    const actor = await currentUser(request);
    const { employeeId } = parseInput(z.object({ employeeId: z.uuid() }).strict(), request.params);
    return clearEmployeeDevice(actor, employeeId);
  });

  app.post('/clock-out', async (request, reply) => {
    const user = await currentUser(request);
    const record = await clockOut(user);
    return reply.code(200).send(record);
  });

  app.get('/today', async (request) => {
    const user = await currentUser(request);
    return todaySummary(user);
  });

  app.get('/me', async (request) => {
    const user = await currentUser(request);
    return myRecordToday(user);
  });

  app.post('/manual', async (request, reply) => {
    const actor = await currentUser(request);
    const input = parseInput(ManualAttendanceInput, request.body);
    return reply.code(201).send(await recordManualAttendance(actor, input));
  });

  app.get('/context', async (request) => {
    const user = await currentUser(request);
    return myClockContext(user);
  });

  app.get('/records', async (request) => {
    const user = await currentUser(request);
    const query = parseInput(
      z
        .object({
          from: z.iso.date().optional(),
          to: z.iso.date().optional(),
          branchCode: BranchCode.optional(),
          employeeId: z.uuid().optional(),
        })
        .strict(),
      request.query,
    );
    return { items: await attendanceRecords(user, query) };
  });
};
