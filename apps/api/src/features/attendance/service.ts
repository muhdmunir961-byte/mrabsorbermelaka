import type { AttendanceState, ClockInInput } from '@mr/shared';
import type { SessionUser } from '../../auth/session.js';
import { conflict, forbidden, notFound, unauthenticated, validationFailed } from '../../errors.js';
import { verifyPin } from '../../auth/pin.js';
import { describeFace, faceLandmarks, matchEnrollment } from '../../face/matcher.js';
import { consumeChallenge, satisfiesAction } from '../face/liveness.js';
import { verifyFaceWithAi } from '../ai/service.js';
import { checkOval } from '../face/service.js';
import { faceRepository } from '../face/repository.js';
import { decryptField, encryptField } from '../../crypto/field.js';
import { prisma } from '../../db.js';
import { env } from '../../env.js';
import { attendanceRepository as repo, workDateFor, type BranchRow, type EmployeeWithBranch } from './repository.js';
import { recordAudit } from '../audit/service.js';
import { verifyBiometricForClockIn } from '../passkeys/service.js';
import { notifyClockInTelegram } from '../telegram/service.js';

const EARTH_RADIUS_M = 6_371_000;
const DEFAULT_SHIFT_START = '08:30';
const DEFAULT_SHIFT_END = '18:30';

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

function parseClock(value: string | null | undefined, fallback: string): number {
  const raw = (value ?? fallback).trim();
  const [h, m] = raw.split(':');
  return Number(h ?? '0') * 60 + Number(m ?? '0');
}

/** Shift hours configured for a branch (app settings shift.<CODE>.start/end). */
async function shiftForBranch(code: string): Promise<{ start: number; end: number }> {
  const rows = await prisma.appSetting.findMany({
    where: { key: { in: [`shift.${code}.start`, `shift.${code}.end`] } },
  });
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    start: parseClock(map.get(`shift.${code}.start`), DEFAULT_SHIFT_START),
    end: parseClock(map.get(`shift.${code}.end`), DEFAULT_SHIFT_END),
  };
}

/** Overtime minutes worked past the branch shift end. */
export function overtimeMinutesFor(clockOutAt: Date, shiftEndMinutes: number): number {
  const over = localMinutesOfDay(clockOutAt) - shiftEndMinutes;
  return over > 0 ? over : 0;
}

function branchDistance(branch: BranchRow, lat: number, lon: number): number {
  return haversineMeters(lat, lon, branch.latitude, branch.longitude);
}

/**
 * Clock in or out with one action: if today's record has no clock-out yet it is
 * closed (clock out), otherwise a new record is opened (clock in).
 */
export async function clockToggle(user: SessionUser, input: ClockInInput, now = new Date()) {
  const workDate = workDateFor(now);
  const open = await repo.openForDate(user.employeeId, workDate);
  if (open && open.clockInAt) {
    const record = await clockOut(user, input, now);
    return { action: 'CLOCK_OUT' as const, record };
  }
  const record = await clockIn(user, input, now);
  return { action: 'CLOCK_IN' as const, record };
}

/** The only accepted clock-in proofs: a face scan or the phone's own passkey. */
export function isAcceptedClockMethod(method: string): boolean {
  return method === 'FACE' || method === 'BIOMETRIC';
}

export async function clockIn(user: SessionUser, input: ClockInInput, now = new Date()) {
  const employee = await repo.findEmployee(user.employeeId);
  if (!employee) throw notFound('Your employee record could not be found');

  const workDate = workDateFor(now);
  const existing = await repo.findForDate(employee.id, workDate);
  if (existing?.clockInAt) throw conflict('You have already clocked in today');

  if (input.method === 'MANUAL') {
    throw forbidden('Manual attendance must be recorded by a foreman');
  }
  if (!isAcceptedClockMethod(input.method)) {
    throw validationFailed(
      [
        {
          path: 'method',
          message: 'Clock-in requires a face scan or your device passkey (Face ID / fingerprint).',
        },
      ],
      'Face scan or passkey required',
    );
  }

  // Which branch is being clocked in at: the chosen one, else the home branch.
  const targetBranch =
    (input.branchCode ? await repo.findBranchByCode(input.branchCode) : null) ??
    (await repo.findBranchByCode(employee.branchCode));
  if (!targetBranch) throw notFound('Branch not found');
  const isOtherBranch = targetBranch.id !== employee.branchId;
  if (isOtherBranch && !input.coverMode) {
    throw validationFailed([
      {
        path: 'coverMode',
        message: 'Choose COVER or SWAP mode to clock in at another branch.',
      },
    ]);
  }

  const distance = branchDistance(targetBranch, input.latitude, input.longitude);
  // Phone GPS is a circle, not a point: a fix reported as ±40 m may really be
  // at the shop. Allow the reported accuracy (capped) on top of the radius.
  const accuracy = Math.min(Math.max(Math.round(input.accuracy ?? 0), 25), 120);
  const allowed = targetBranch.geofenceRadiusM + accuracy;
  if (distance > allowed) {
    throw validationFailed(
      [
        {
          path: 'location',
          message: `You are ${distance} m from ${targetBranch.name}. Clock-in must be within ${allowed} m.`,
        },
      ],
      'Outside the workshop geofence',
    );
  }
  const { deviceId, ai } = await authorizeClock(user, employee, input);
  return openAttendance(user, employee, input, now, targetBranch, distance, deviceId, ai);
}

async function authorizeClock(
  user: SessionUser,
  employee: EmployeeWithBranch,
  input: ClockInInput,
): Promise<{ deviceId: string; ai: { confidence: number; reason: string; same: boolean | null } | null }> {
  let credentialId: string | null = null;
  let aiVerdict: { confidence: number; reason: string; same: boolean | null } | null = null;
  // A face on file is mandatory before any clock action, passkey included.
  const enrollment = await faceRepository.find(employee.id);
  if (!enrollment) {
    throw validationFailed(
      [{ path: 'method', message: 'Your face is not enrolled yet. Enrol your face first.' }],
      'Face enrolment required',
    );
  }

  if (input.passkeyResponse) {
    const verified = await verifyBiometricForClockIn(user, input.passkeyResponse);
    if (!verified.credentialId) throw unauthenticated('Invalid passkey');
    credentialId = verified.credentialId;
  } else if (input.method !== 'FACE') {
    // Passkey (Face ID / fingerprint) is the device login; a non-face action still needs it.
    throw unauthenticated('A fresh passkey assertion is required');
  }

  if (input.method === 'PIN') {
    if (!verifyPin(input.pin ?? '', employee.pinHash)) {
      throw unauthenticated('That PIN is not valid');
    }
  } else if (input.method === 'FACE') {
    // The face must sit inside the oval guide before the descriptor is compared.
    const image = input.faceImage ?? '';
    const described = await describeFace(image);
    const oval = checkOval(described);
    if (!oval.ok) {
      throw validationFailed([{ path: 'faceImage', message: oval.message }], 'Face not in oval');
    }
    // Liveness: the capture must satisfy the single-use challenge that was
    // issued for this employee a moment ago. A still photo of a face cannot
    // blink, turn or open its mouth, so a printed selfie / screen grab fails.
    const liveness = consumeChallenge(input.livenessId, employee.id);
    if (!liveness.ok) {
      throw validationFailed(
        [
          {
            path: 'livenessId',
            message:
              liveness.reason === 'wrong_user'
                ? 'Liveness check belongs to another employee.'
                : 'Liveness check expired or was already used. Try again.',
          },
        ],
        'Liveness check required',
      );
    }
    const landmarks = await faceLandmarks(image);
    if (!satisfiesAction(liveness.action, landmarks)) {
      throw validationFailed(
        [
          {
            path: 'livenessId',
            message: 'Liveness check failed. Face the camera and follow the prompt again.',
          },
        ],
        'Liveness check failed',
      );
    }
    const stored = decryptField(enrollment.descriptorEnc);
    // Reuse the descriptor already extracted above: comparing two 128-d vectors
    // in JS avoids running the detector a second time (seconds on CPU).
    let distance: number | null = null;
    try {
      const parsed = JSON.parse(stored) as { descriptor?: number[] };
      if (Array.isArray(parsed.descriptor) && parsed.descriptor.length === 128 && described.descriptor) {
        let sum = 0;
        for (let i = 0; i < 128; i += 1) {
          const diff = (parsed.descriptor[i] ?? 0) - (described.descriptor[i] ?? 0);
          sum += diff * diff;
        }
        distance = Math.sqrt(sum);
      }
    } catch {
      distance = null;
    }
    let matched: boolean;
    if (distance !== null) {
      matched = distance <= env.FACE_MATCH_THRESHOLD;
    } else {
      const result = await matchEnrollment(stored, image, undefined);
      matched = result.faceFound && result.match;
    }
    // Mandatory AI analysis: every clock-in face capture is read by the vision
    // model. It must return a verdict (no verdict = no clock-in) and it can
    // also act as the identifier when the local descriptor is just outside the
    // threshold.
    const reference = decryptField(enrollment.referenceEnc);
    const ai = await verifyFaceWithAi(reference, image).catch(() => null);
    if (!ai) {
      throw validationFailed(
        [
          {
            path: 'faceImage',
            message: 'AI face analysis did not answer. Check the connection and scan again.',
          },
        ],
        'AI face analysis required',
      );
    }
    if (ai.isFace === false) {
      throw validationFailed(
        [
          {
            path: 'faceImage',
            message: `Face not accepted${ai.reason ? `: ${ai.reason}` : ''}. Hold the phone steady, keep the whole face in frame in good light.`,
          },
        ],
        'Face not accepted by AI check',
      );
    }
    aiVerdict = { confidence: ai.confidence, reason: ai.reason, same: matched && ai.same ? true : ai.same };
    // The vision model is the final authority on who is in the picture: a screen
    // photo, a different person or an unreadable face is refused even when the
    // 128-d descriptor is close.
    if (!ai.same) {
      throw unauthenticated(
        `Face did not match your enrolled face${ai.reason ? `: ${ai.reason}` : ''}. Try again or enrol your face again.`,
      );
    }
    if (!matched && ai.confidence >= 70) matched = true;
    if (!matched) {
      throw unauthenticated('Face did not match. Try again or enrol your face again.');
    }
  } else if (input.method !== 'BIOMETRIC') {
    throw forbidden('Manual attendance must be recorded by a foreman');
  }

  if (credentialId) {
    const deviceId = `pk:${credentialId}`;
    const { count } = await repo.bindDevice(employee.id, deviceId);
    if (count !== 1) {
      await recordAudit({
        actor: user,
        action: 'DEVICE_REFUSED',
        entityType: 'Employee',
        entityId: employee.id,
      });
      throw forbidden('Passkey does not match the existing binding. Ask HR to reset your device.');
    }
    return { deviceId, ai: aiVerdict };
  }
  // Face scan identified the employee; no passkey credential is bound to it.
  return { deviceId: `face:${employee.id}`, ai: aiVerdict };
}

async function openAttendance(
  user: SessionUser,
  employee: EmployeeWithBranch,
  input: ClockInInput,
  now: Date,
  targetBranch: BranchRow,
  distance: number,
  deviceId: string,
  ai: { confidence: number; reason: string; same: boolean | null } | null,
) {
  const workDate = workDateFor(now);
  const isOtherBranch = targetBranch.id !== employee.branchId;

  const shift = await shiftForBranch(targetBranch.code);
  const lateMinutes = Math.max(localMinutesOfDay(now) - shift.start, 0);

  const record = await repo.create({
    employeeId: employee.id,
    workDate,
    state: lateMinutes > 0 ? 'LATE' : 'PRESENT',
    method: input.method,
    clockInAt: now,
    geofenceDistanceM: distance,
    lateMinutes,
    branchId: targetBranch.id,
    coverMode: isOtherBranch ? (input.coverMode ?? null) : null,
    faceImageEnc: input.method === 'FACE' && input.faceImage ? encryptField(input.faceImage) : null,
    deviceId,
    clockInLat: input.latitude,
    clockInLon: input.longitude,
    clockInAccuracyM: Math.round(input.accuracy ?? 0),
    aiVerdict: ai ? 'ACCEPTED' : null,
    aiConfidence: ai ? ai.confidence : null,
    aiReason: ai ? ai.reason : null,
  });
  await recordAudit({
    actor: user,
    action: 'CLOCK_IN',
    entityType: 'AttendanceRecord',
    entityId: record.id,
    metadata: {
      state: record.state,
      method: record.method,
      lateMinutes,
      branch: targetBranch.code,
      coverMode: record.coverMode,
      distance,
      lat: input.latitude,
      lon: input.longitude,
      accuracyM: Math.round(input.accuracy ?? 0),
      aiVerdict: ai ? 'ACCEPTED' : null,
      aiConfidence: ai ? ai.confidence : null,
      aiSame: ai ? ai.same : null,
    },
  });

  // Telegram gets every clock-in (name, branch, time, status, distance) plus the face photo.
  void notifyClockInTelegram({
    employeeName: employee.fullName,
    branchName: targetBranch.name,
    method: input.method,
    state: record.state,
    clockInAt: now,
    distanceM: distance,
    coverMode: record.coverMode,
    faceImageData: input.method === 'FACE' ? (input.faceImage ?? null) : null,
  }).catch(() => null);

  return { ...record, deviceId: null, aiCheck: ai };
}

export async function clockOut(user: SessionUser, input: ClockInInput, now = new Date()) {
  const workDate = workDateFor(now);
  const open = await repo.openForDate(user.employeeId, workDate);
  if (!open?.clockInAt) throw notFound('There is no open attendance record for today');
  const employee = await repo.findEmployee(user.employeeId);
  if (!employee) throw notFound('Your employee record could not be found');
  const { ai } = await authorizeClock(user, employee, input);
  const branch = open.branchId
    ? await prisma.branch.findUnique({ where: { id: open.branchId } })
    : null;
  const shift = await shiftForBranch(branch?.code ?? 'MELAKA_UTAMA');
  // How far the clock-out scan happened from the branch, and how long the shift ran.
  const outDistance = branch
    ? branchDistance(branch, input.latitude, input.longitude)
    : null;
  const workedMinutes = open.clockInAt
    ? Math.max(0, Math.round((now.getTime() - open.clockInAt.getTime()) / 60_000))
    : null;
  const record = await repo.close(open.id, now, overtimeMinutesFor(now, shift.end), {
    clockOutLat: input.latitude,
    clockOutLon: input.longitude,
    clockOutAccuracyM: Math.round(input.accuracy ?? 0),
    clockOutDistanceM: outDistance,
    workedMinutes,
    clockOutAiVerdict: ai ? 'ACCEPTED' : null,
    clockOutAiConfidence: ai ? ai.confidence : null,
    clockOutAiReason: ai ? ai.reason : null,
    clockOutFaceImageEnc: input.method === 'FACE' && input.faceImage ? encryptField(input.faceImage) : null,
  });
  await recordAudit({
    actor: user,
    action: 'CLOCK_OUT',
    entityType: 'AttendanceRecord',
    entityId: record.id,
    metadata: {
      overtimeMinutes: record.overtimeMinutes,
      workedMinutes,
      distance: outDistance,
      lat: input.latitude,
      lon: input.longitude,
      accuracyM: Math.round(input.accuracy ?? 0),
      aiVerdict: ai ? 'ACCEPTED' : null,
      aiConfidence: ai ? ai.confidence : null,
    },
  });
  return { ...record, deviceId: null, aiCheck: ai };
}

export async function myAvatar(user: SessionUser) {
  const employee = await prisma.employee.findUnique({
    where: { id: user.employeeId },
    select: { avatarUrl: true },
  });
  if (!employee) throw notFound('Your employee record could not be found');
  return employee;
}

export async function updateMyAvatar(user: SessionUser, avatarUrl: string | null) {
  const result = await prisma.employee.update({
    where: { id: user.employeeId },
    data: { avatarUrl },
    select: { avatarUrl: true },
  });
  await recordAudit({
    actor: user,
    action: avatarUrl === null ? 'AVATAR_REMOVED' : 'AVATAR_UPDATED',
    entityType: 'Employee',
    entityId: user.employeeId,
  });
  return result;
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
  const branch = record.branchId
    ? await prisma.branch.findUnique({ where: { id: record.branchId } })
    : null;
  return {
    id: record.id,
    state: record.state,
    method: record.method,
    clockInAt: record.clockInAt ? record.clockInAt.toISOString() : null,
    clockOutAt: record.clockOutAt ? record.clockOutAt.toISOString() : null,
    lateMinutes: record.lateMinutes,
    geofenceDistanceM: record.geofenceDistanceM,
    clockOutDistanceM: record.clockOutDistanceM,
    clockInAccuracyM: record.clockInAccuracyM,
    clockOutAccuracyM: record.clockOutAccuracyM,
    workedMinutes: record.workedMinutes,
    overtimeMinutes: record.overtimeMinutes,
    coverMode: record.coverMode,
    aiConfidence: record.aiConfidence,
    aiReason: record.aiReason,
    clockOutAiConfidence: record.clockOutAiConfidence,
    branchCode: branch?.code ?? null,
    branchName: branch?.name ?? null,
  };
}

/**
 * What the clock-in screen needs before the employee acts: every branch with its
 * real coordinates and geofence radius, the home branch, and shift hours.
 */
export async function myClockContext(user: SessionUser) {
  const employee = await repo.findEmployee(user.employeeId);
  if (!employee) throw notFound('Your employee record could not be found');
  const branches = await repo.listBranches();
  const settings = await prisma.appSetting.findMany({ where: { key: { startsWith: 'shift.' } } });
  const map = new Map(settings.map((r) => [r.key, r.value]));
  return {
    branchName: employee.branchName,
    branchCode: employee.branchCode,
    geofenceRadiusM: employee.geofenceRadiusM,
    employeeId: employee.id,
    branches: branches.map((b) => ({
      code: b.code,
      name: b.name,
      latitude: b.latitude,
      longitude: b.longitude,
      geofenceRadiusM: b.geofenceRadiusM,
      shiftStart: map.get(`shift.${b.code}.start`) ?? DEFAULT_SHIFT_START,
      shiftEnd: map.get(`shift.${b.code}.end`) ?? DEFAULT_SHIFT_END,
    })),
  };
}

/** HR/owner clears the bound device so the employee can register a new one. */
export async function clearEmployeeDevice(actor: SessionUser, employeeId: string) {
  if (!['ADMIN_HR', 'OWNER', 'PRODUCER'].includes(actor.role)) {
    throw forbidden('Only Admin/HR or the Owner can reset a device');
  }
  await repo.clearDevice(employeeId);
  await recordAudit({
    actor,
    action: 'DEVICE_RESET',
    entityType: 'Employee',
    entityId: employeeId,
  });
  return { ok: true };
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
        branchId: employee.branchId,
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
    clockOutDistanceM: row.clockOutDistanceM,
    clockInAccuracyM: row.clockInAccuracyM,
    clockOutAccuracyM: row.clockOutAccuracyM,
    clockInLat: row.clockInLat,
    clockInLon: row.clockInLon,
    clockOutLat: row.clockOutLat,
    clockOutLon: row.clockOutLon,
    workedMinutes: row.workedMinutes,
    lateMinutes: row.lateMinutes,
    overtimeMinutes: row.overtimeMinutes,
    coverMode: row.coverMode,
    aiVerdict: row.aiVerdict,
    aiConfidence: row.aiConfidence,
    aiReason: row.aiReason,
    clockOutAiVerdict: row.clockOutAiVerdict,
    clockOutAiConfidence: row.clockOutAiConfidence,
    clockOutAiReason: row.clockOutAiReason,
  }));
}

/**
 * Proof pack for one attendance record: the decrypted clock-in / clock-out
 * selfies plus the GPS, AI and timing facts. Used by the accident report for
 * insurance and PERKESO claims. Managers see anyone; staff only themselves.
 */
export async function attendanceProof(user: SessionUser, recordId: string) {
  const row = await prisma.attendanceRecord.findUnique({
    where: { id: recordId },
    include: {
      employee: {
        select: {
          id: true,
          fullName: true,
          role: true,
          branch: { select: { code: true, name: true } },
        },
      },
    },
  });
  if (!row) throw notFound('Attendance record not found');
  const manager =
    user.role === 'FOREMAN' ||
    user.role === 'ADMIN_HR' ||
    user.role === 'OWNER' ||
    user.role === 'PRODUCER';
  if (!manager && row.employeeId !== user.employeeId) {
    throw forbidden('You can only view your own attendance proof');
  }
  const safeDecrypt = (value: string | null): string | null => {
    if (!value) return null;
    try {
      return decryptField(value);
    } catch {
      return null;
    }
  };
  const branch =
    row.branchId
      ? await prisma.branch.findUnique({ where: { id: row.branchId } })
      : null;
  return {
    id: row.id,
    employeeId: row.employeeId,
    employeeName: row.employee.fullName,
    employeeRole: row.employee.role,
    homeBranch: row.employee.branch,
    branchCode: branch?.code ?? row.employee.branch.code,
    branchName: branch?.name ?? row.employee.branch.name,
    workDate: row.workDate.toISOString().slice(0, 10),
    state: row.state,
    method: row.method,
    clockInAt: row.clockInAt ? row.clockInAt.toISOString() : null,
    clockOutAt: row.clockOutAt ? row.clockOutAt.toISOString() : null,
    lateMinutes: row.lateMinutes,
    overtimeMinutes: row.overtimeMinutes,
    workedMinutes: row.workedMinutes,
    coverMode: row.coverMode,
    geofenceDistanceM: row.geofenceDistanceM,
    clockOutDistanceM: row.clockOutDistanceM,
    clockInLat: row.clockInLat,
    clockInLon: row.clockInLon,
    clockInAccuracyM: row.clockInAccuracyM,
    clockOutLat: row.clockOutLat,
    clockOutLon: row.clockOutLon,
    clockOutAccuracyM: row.clockOutAccuracyM,
    aiVerdict: row.aiVerdict,
    aiConfidence: row.aiConfidence,
    aiReason: row.aiReason,
    clockOutAiVerdict: row.clockOutAiVerdict,
    clockOutAiConfidence: row.clockOutAiConfidence,
    clockOutAiReason: row.clockOutAiReason,
    clockInPhoto: safeDecrypt(row.faceImageEnc),
    clockOutPhoto: safeDecrypt(row.clockOutFaceImageEnc),
  };
}

/**
 * Everything the accident report needs in one payload: the attendance proof
 * (selfies, GPS, AI verdict, timing) plus company and insurance details from
 * settings, so the report can be printed for PERKESO / the insurer without
 * another round trip.
 */
export async function attendanceAccidentReport(user: SessionUser, recordId: string) {
  const proof = await attendanceProof(user, recordId);
  const rows = await prisma.appSetting.findMany({
    where: {
      key: {
        in: [
          'company.name',
          'company.address',
          'company.phone',
          'company.email',
          'company.registrationNo',
          'company.employerNo',
          'company.perkesoSocsoNo',
          'company.insuranceName',
          'company.insurancePolicyNo',
          'company.insurancePhone',
        ],
      },
    },
  });
  const settings: Record<string, string> = {};
  for (const row of rows) settings[row.key] = row.value;
  const employee = await prisma.employee.findUnique({
    where: { id: proof.employeeId },
    select: { phone: true, joinedOn: true, role: true },
  });
  return {
    ...proof,
    employeePhone: employee?.phone ?? null,
    employeeJoinedOn: employee?.joinedOn.toISOString().slice(0, 10) ?? null,
    company: {
      name: settings['company.name'] ?? 'MR. Absorber Melaka',
      address: settings['company.address'] ?? '',
      phone: settings['company.phone'] ?? '',
      email: settings['company.email'] ?? '',
      registrationNo: settings['company.registrationNo'] ?? '',
      employerNo: settings['company.employerNo'] ?? '',
      perkesoSocsoNo: settings['company.perkesoSocsoNo'] ?? '',
      insuranceName: settings['company.insuranceName'] ?? '',
      insurancePolicyNo: settings['company.insurancePolicyNo'] ?? '',
      insurancePhone: settings['company.insurancePhone'] ?? '',
    },
  };
}
