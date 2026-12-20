/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { ADMIN_ROLES, requireRole } from '../../auth/guard.js';
import { prisma } from '../../db.js';
import { parseInput } from '../../validate.js';

function csvCell(value: unknown): string {
  let text = '';
  if (value !== null && value !== undefined) {
    if (typeof value === 'string') text = value;
    else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
      text = value.toString();
    } else {
      text = JSON.stringify(value) ?? '';
    }
  }
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const AttendanceQuery = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .strict();

const LeaveQuery = z
  .object({
    year: z.coerce.number().int().min(2000).max(2100).optional(),
  })
  .strict();

const RunIdParams = z.object({ runId: z.uuid() }).strict();

export const exportRoutes: FastifyPluginAsync = async (app) => {
  app.get('/employees.csv', async (request, reply) => {
    await requireRole(request, ADMIN_ROLES);
    const rows = await prisma.employee.findMany({
      include: { branch: { select: { code: true } } },
      orderBy: { fullName: 'asc' },
    });
    const csv = toCsv(
      ['id', 'fullName', 'phone', 'email', 'role', 'status', 'branch', 'joinedOn'],
      rows.map((row) => [
        row.id,
        row.fullName,
        row.phone,
        row.email,
        row.role,
        row.status,
        row.branch.code,
        row.joinedOn.toISOString().slice(0, 10),
      ]),
    );
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="employees.csv"')
      .send(csv);
  });

  app.get('/attendance.csv', async (request, reply) => {
    await requireRole(request, ADMIN_ROLES);
    const { from, to } = parseInput(AttendanceQuery, request.query);
    const end = to ? new Date(`${to}T23:59:59.999Z`) : new Date();
    const start = from
      ? new Date(`${from}T00:00:00.000Z`)
      : new Date(end.getTime() - 30 * 86_400_000);
    const rows = await prisma.attendanceRecord.findMany({
      where: { workDate: { gte: start, lte: end } },
      include: { employee: { select: { fullName: true, phone: true } } },
      orderBy: [{ workDate: 'asc' }, { createdAt: 'asc' }],
      take: 10_000,
    });
    const csv = toCsv(
      [
        'date',
        'employee',
        'phone',
        'state',
        'method',
        'clockInAt',
        'clockOutAt',
        'lateMinutes',
        'distanceM',
      ],
      rows.map((row) => [
        row.workDate.toISOString().slice(0, 10),
        row.employee.fullName,
        row.employee.phone,
        row.state,
        row.method,
        row.clockInAt?.toISOString() ?? '',
        row.clockOutAt?.toISOString() ?? '',
        row.lateMinutes,
        row.geofenceDistanceM ?? '',
      ]),
    );
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="attendance.csv"')
      .send(csv);
  });

  app.get('/leave.csv', async (request, reply) => {
    await requireRole(request, ADMIN_ROLES);
    const { year } = parseInput(LeaveQuery, request.query);
    const currentYear = year ?? new Date().getUTCFullYear();
    const rows = await prisma.leaveRequest.findMany({
      where: {
        startDate: {
          gte: new Date(Date.UTC(currentYear, 0, 1)),
          lt: new Date(Date.UTC(currentYear + 1, 0, 1)),
        },
      },
      include: { employee: { select: { fullName: true, phone: true } } },
      orderBy: { startDate: 'asc' },
      take: 10_000,
    });
    const csv = toCsv(
      [
        'id',
        'employee',
        'phone',
        'type',
        'status',
        'startDate',
        'endDate',
        'days',
        'reason',
        'decisionNote',
      ],
      rows.map((row) => [
        row.id,
        row.employee.fullName,
        row.employee.phone,
        row.type,
        row.status,
        row.startDate.toISOString().slice(0, 10),
        row.endDate.toISOString().slice(0, 10),
        row.days,
        row.reason,
        row.decisionNote ?? '',
      ]),
    );
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="leave-${currentYear}.csv"`)
      .send(csv);
  });

  app.get('/payroll/:runId.csv', async (request, reply) => {
    await requireRole(request, ADMIN_ROLES);
    const { runId } = parseInput(RunIdParams, request.params);
    const run = await prisma.payrollRun.findUnique({
      where: { id: runId },
      include: {
        lines: {
          include: { employee: { select: { fullName: true, phone: true, role: true } } },
          orderBy: { employee: { fullName: 'asc' } },
        },
      },
    });
    if (!run) {
      return reply.code(404).send({
        error: {
          code: 'NOT_FOUND',
          message: 'Payroll run not found',
          correlationId: String(request.id),
        },
      });
    }
    const csv = toCsv(
      [
        'employee',
        'phone',
        'role',
        'baseSalarySen',
        'overtimeHours',
        'commissionSen',
        'deductionsSen',
        'netPaySen',
        'grossPaySen',
        'epfEmployeeSen',
        'epfEmployerSen',
        'socsoEmployeeSen',
        'socsoEmployerSen',
        'eisEmployeeSen',
        'eisEmployerSen',
        'pcbSen',
      ],
      run.lines.map((line) => [
        line.employee.fullName,
        line.employee.phone,
        line.employee.role,
        line.baseSalarySen,
        line.overtimeHours,
        line.commissionSen,
        line.deductionsSen,
        line.netPaySen,
        line.grossPaySen,
        line.epfEmployeeSen,
        line.epfEmployerSen,
        line.socsoEmployeeSen,
        line.socsoEmployerSen,
        line.eisEmployeeSen,
        line.eisEmployerSen,
        line.pcbSen,
      ]),
    );
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header(
        'content-disposition',
        `attachment; filename="payroll-${run.periodYear}-${String(run.periodMonth).padStart(2, '0')}.csv"`,
      )
      .send(csv);
  });
};
