import type { FastifyRequest } from 'fastify';
import { Role } from '@mr/shared';
import { prisma } from '../db.js';
import { forbidden, unauthenticated } from '../errors.js';
import { SESSION_COOKIE, verifySessionToken, type SessionUser } from './session.js';

/**
 * Read and verify the session on every protected request. The token is checked
 * against the server-side Session row (revocation, idle timeout, absolute expiry)
 * and the employee is re-read so a suspended/terminated account loses access
 * immediately instead of keeping a 12-hour token alive.
 */
export async function currentUser(request: FastifyRequest): Promise<SessionUser> {
  const session = await verifySessionToken(request.cookies[SESSION_COOKIE]);
  if (!session) throw unauthenticated();

  const row = await prisma.employee.findUnique({
    where: { id: session.employeeId },
    select: {
      id: true,
      fullName: true,
      role: true,
      status: true,
      branchId: true,
      branch: { select: { code: true } },
    },
  });
  if (!row || row.status !== 'ACTIVE') throw unauthenticated();

  const role = Role.safeParse(row.role);
  if (!role.success) throw unauthenticated();

  return {
    sessionId: session.sessionId,
    employeeId: row.id,
    role: role.data,
    fullName: row.fullName,
    expiresAt: session.expiresAt,
    branchId: row.branchId,
    branchCode: row.branch.code,
  };
}

/** Deny by default: a handler that names no allowed role is reachable by any signed-in user. */
export async function requireRole(
  request: FastifyRequest,
  allowed: readonly Role[],
): Promise<SessionUser> {
  const user = await currentUser(request);
  if (!allowed.includes(user.role)) throw forbidden();
  return user;
}

export const ADMIN_ROLES: readonly Role[] = ['ADMIN_HR', 'OWNER', 'PRODUCER'] as const;
export const OPERATIONS_ROLES: readonly Role[] = [
  'FOREMAN',
  'ADMIN_HR',
  'OWNER',
  'PRODUCER',
] as const;


/** Roles that may see every branch. Every other role is locked to its own branch. */
export const ALL_BRANCH_ROLES: readonly Role[] = ['ADMIN_HR', 'OWNER', 'PRODUCER'] as const;

/**
 * Branch isolation for reads and writes: managers/admin/owner see all branches,
 * everyone else only their own branch (plus any branch they are covering today
 * through an attendance record marked COVER/SWAP).
 */
export async function branchScope(
  user: SessionUser,
): Promise<{ all: boolean; branchIds: string[] }> {
  const employee = await prisma.employee.findUnique({
    where: { id: user.employeeId },
    select: { branchId: true },
  });
  const own = employee?.branchId ? [employee.branchId] : [];
  if (ALL_BRANCH_ROLES.includes(user.role)) return { all: true, branchIds: [] };
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const covers = await prisma.attendanceRecord.findMany({
    where: {
      employeeId: user.employeeId,
      workDate: { gte: today },
      branchId: { not: null },
      coverMode: { in: ['COVER', 'SWAP'] },
    },
    select: { branchId: true },
  });
  const ids = new Set<string>(own);
  for (const row of covers) if (row.branchId) ids.add(row.branchId);
  return { all: false, branchIds: [...ids] };
}
