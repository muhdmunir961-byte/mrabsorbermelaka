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
  attendanceProof,
  attendanceAccidentReport,
  clearEmployeeDevice,
  clockIn,
  clockOut,
  clockToggle,
  myAvatar,
  updateMyAvatar,
  myClockContext,
  myRecordToday,
  recordManualAttendance,
  todaySummary,
} from './service.js';

const jpegPrefix = 'data:image/jpeg;base64,';
const AvatarInput = z.object({
  avatarUrl: z.string().max(120_000).refine((value) => {
    if (!value.startsWith(jpegPrefix) || value.length > 120_000) return false;
    const encoded = value.slice(jpegPrefix.length);
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded || bytes.length < 12) return false;
    if (bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) {
      return false;
    }
    // Require a JPEG frame with dimensions and a scan, not just a MIME prefix.
    let frame = false;
    for (let i = 2; i + 4 <= bytes.length; ) {
      if (bytes[i] !== 0xff) return false;
      const marker = bytes.readUInt16BE(i);
      const size = bytes.readUInt16BE(i + 2);
      const next = i + 2 + size;
      if (size < 2 || next > bytes.length - 2) return false;
      if (marker === 0xffc0 || marker === 0xffc1 || marker === 0xffc2) {
        if (size < 11 || !bytes.readUInt16BE(i + 5) || !bytes.readUInt16BE(i + 7)) return false;
        frame = true;
      }
      if (marker === 0xffda) return frame && size >= 8 && next < bytes.length - 2;
      i = next;
    }
    return false;
  }, 'Expected a base64 JPEG data URL').nullable(),
}).strict();

export const attendanceRoutes: FastifyPluginAsync = async (app) => {
  app.get('/avatar', async (request) => myAvatar(await currentUser(request)));

  app.put('/avatar', async (request) => {
    const user = await currentUser(request);
    const { avatarUrl } = parseInput(AvatarInput, request.body);
    return updateMyAvatar(user, avatarUrl);
  });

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

  app.post('/clock-out', { bodyLimit: 4_500_000 }, async (request, reply) => {
    const user = await currentUser(request);
    const input = parseInput(ClockInInput, request.body);
    const record = await clockOut(user, input);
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

  const RecordIdParams = z.object({ recordId: z.uuid() }).strict();

  app.get('/records/:recordId/proof', async (request) => {
    const user = await currentUser(request);
    const { recordId } = parseInput(RecordIdParams, request.params);
    return attendanceProof(user, recordId);
  });

  app.get('/records/:recordId/accident-report', async (request) => {
    const user = await currentUser(request);
    const { recordId } = parseInput(RecordIdParams, request.params);
    return attendanceAccidentReport(user, recordId);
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
