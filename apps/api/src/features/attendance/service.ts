import type { AttendanceState, ClockInInput } from '@mr/shared';
import type { SessionUser } from '../../auth/session.js';
import { conflict, forbidden, notFound, unauthenticated, validationFailed } from '../../errors.js';
import { verifyPin } from '../../auth/pin.js';
import { matchEnrollment } from '../../face/matcher.js';
import { faceRepository } from '../face/repository.js';
import { decryptField } from '../../crypto/field.js';
import { attendanceRepository as repo, workDateFor } from './repository.js';
import { recordAudit } from '../audit/service.js';
import { verifyBiometricForClockIn } from '../passkeys/service.js';

/** The workshop opens at 09:00 in Melaka; anything after that is late. */
const SHIFT_START_MINUTES = 9 * 60;

const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(toLat - fromLat);
  const dLon = toRad(toLon - fromLon);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(fromLat)) * Math.cos(toRad(toLat)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a)));
}

/** Minutes since midnight in the workshop's timezone, independent of server TZ. */
function localMinutesOfDay(instant: Date): number {
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(instant);
  const [hour = '0', minute = '0'] = formatted.split(':');
  return Number(hour) * 60 + Number(minute);
}

export async function clockIn(user: SessionUser, input: ClockInInput, now = new Date()) {
  const employee = await repo.findEmployee(user.employeeId);
  if (!employee) throw notFound('Your employee record could not be found');

  const workDate = workDateFor(now);
  const existing = await repo.findForDate(employee.id, workDate);
  if (existing?.clockInAt) throw conflict('You have already clocked in today');

  // Only a foreman or above may record attendance on behalf of someone else.
  if (input.method === 'MANUAL') {
    throw forbidden('Manual attendance must be recorded by a foreman');
  }

  if (input.method === 'PIN') {
    if (!verifyPin(input.pin ?? '', employee.pinHash)) {
      throw unauthenticated('That PIN is not valid');
    }
  } else if (input.method === 'BIOMETRIC') {
    await verifyBiometricForClockIn(user, input.passkeyResponse);
  } else if (input.method === 'FACE') {
    const enrollment = await faceRepository.find(employee.id);
    if (!enrollment) {
      throw validationFailed(
        [{ path: 'method', message: 'Wajah anda belum didaftarkan. Daftar wajah dahulu.' }],
        'Face enrolment required',
      );
    }
    const stored = decryptField(enrollment.descriptorEnc);
    const result = await matchEnrollment(stored, input.faceImage ?? '', undefined);
    if (!result.faceFound || !result.match) {
      throw unauthenticated('Wajah tidak sepadan. Cuba lagi atau guna PIN.');
    }
  } else {
    throw validationFailed([{ path: 'method', message: 'Kaedah daftar masuk tidak sah.' }]);
  }

  const distance = haversineMeters(
    input.latitude,
    input.longitude,
    employee.latitude,
    employee.longitude,
  );

  if (distance > employee.geofenceRadiusM) {
    throw validationFailed(
      [
        {
          path: 'location',
          message: `You are ${distance} m from ${employee.branchName}. Clock in within ${employee.geofenceRadiusM} m.`,
        },
      ],
      'Outside the workshop geofence',
    );
  }

  const lateMinutes = Math.max(localMinutesOfDay(now) - SHIFT_START_MINUTES, 0);

  const record = await repo.create({
    employeeId: employee.id,
    workDate,
    state: lateMinutes > 0 ? 'LATE' : 'PRESENT',
    method: input.method,
    clockInAt: now,
    geofenceDistanceM: distance,
    lateMinutes,
  });
  await recordAudit({
    actor: user,
    action: 'CLOCK_IN',
    entityType: 'AttendanceRecord',
    entityId: record.id,
    metadata: { state: record.state, method: record.method, lateMinutes },
  });
  return record;
}

export async function clockOut(user: SessionUser, now = new Date()) {
  const workDate = workDateFor(now);
  const open = await repo.openForDate(user.employeeId, workDate);
  if (!open) throw notFound('There is no open attendance record for today');
  const record = await repo.close(open.id, now);
  await recordAudit({
    actor: user,
    action: 'CLOCK_OUT',
    entityType: 'AttendanceRecord',
    entityId: record.id,
  });
  return record;
}

export async function todaySummary(user: SessionUser, now = new Date()) {
  const employee = await repo.findEmployee(user.employeeId);
  const counts = await repo.countsForDate(workDateFor(now), employee?.branchId);
  return counts;
}

/** The signed-in employee's own record for today, or null if they have not clocked in. */
export async function myRecordToday(user: SessionUser, now = new Date()) {
  const record = await repo.findForDate(user.employeeId, workDateFor(now));
  if (!record) return null;
  return {
    id: record.id,
    state: record.state,
    method: record.method,
    clockInAt: record.clockInAt ? record.clockInAt.toISOString() : null,
    clockOutAt: record.clockOutAt ? record.clockOutAt.toISOString() : null,
    lateMinutes: record.lateMinutes,
    geofenceDistanceM: record.geofenceDistanceM,
  };
}

/**
 * What the clock-in screen needs before the employee acts: which branch they
 * belong to and how far the geofence reaches. No coordinates are exposed.
 */
export async function myClockContext(user: SessionUser) {
  const employee = await repo.findEmployee(user.employeeId);
  if (!employee) throw notFound('Your employee record could not be found');
  return {
    branchName: employee.branchName,
    branchCode: employee.branchCode,
    geofenceRadiusM: employee.geofenceRadiusM,
    shiftStartLabel: '09:00',
  };
}

export async function recordManualAttendance(
  actor: SessionUser,
  input: { employeeId: string; date: string; state: AttendanceState; note: string },
) {
  if (
    actor.role !== 'FOREMAN' &&
    actor.role !== 'ADMIN_HR' &&
    actor.role !== 'OWNER' &&
    actor.role !== 'PRODUCER'
  ) {
    throw forbidden('Manual attendance must be recorded by a foreman or above');
  }
  const employee = await repo.findEmployee(input.employeeId);
  if (!employee) throw notFound('Employee not found');
  const workDate = new Date(`${input.date}T00:00:00.000Z`);
  const existing = await repo.findForDate(input.employeeId, workDate);
  const record = existing
    ? await repo.upsertManual(existing.id, input.state)
    : await repo.create({
        employeeId: input.employeeId,
        workDate,
        state: input.state,
        method: 'MANUAL',
        clockInAt: null,
        geofenceDistanceM: null,
        lateMinutes: 0,
      });
  await recordAudit({
    actor,
    action: 'ATTENDANCE_MANUAL',
    entityType: 'AttendanceRecord',
    entityId: record.id,
    metadata: {
      employeeId: input.employeeId,
      date: input.date,
      state: input.state,
      note: input.note,
    },
  });
  return record;
}

export async function attendanceRecords(
  user: SessionUser,
  query: { from?: string; to?: string; branchCode?: string; employeeId?: string },
) {
  const from = query.from ? new Date(`${query.from}T00:00:00.000Z`) : workDateFor();
  const to = query.to
    ? new Date(`${query.to}T23:59:59.999Z`)
    : new Date(from.getTime() + 86_400_000 - 1);
  const manager =
    user.role === 'FOREMAN' ||
    user.role === 'ADMIN_HR' ||
    user.role === 'OWNER' ||
    user.role === 'PRODUCER';
  const employeeId = manager ? query.employeeId : user.employeeId;
  const rows = await repo.listRecords({
    from,
    to,
    ...(manager && query.branchCode ? { branchCode: query.branchCode } : {}),
    ...(employeeId ? { employeeId } : {}),
  });
  return rows.map((row) => ({
    id: row.id,
    employeeId: row.employeeId,
    employeeName: row.employee.fullName,
    employeeRole: row.employee.role,
    branchCode: row.employee.branch.code,
    workDate: row.workDate.toISOString().slice(0, 10),
    state: row.state,
    method: row.method,
    clockInAt: row.clockInAt ? row.clockInAt.toISOString() : null,
    clockOutAt: row.clockOutAt ? row.clockOutAt.toISOString() : null,
    geofenceDistanceM: row.geofenceDistanceM,
    lateMinutes: row.lateMinutes,
  }));
}
