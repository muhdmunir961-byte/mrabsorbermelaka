import type { FastifyRequest } from 'fastify';
import { Role } from '@mr/shared';
import { prisma } from '../db.js';
import { forbidden, unauthenticated } from '../errors.js';
import { SESSION_COOKIE, decodeSession, type SessionUser } from './session.js';

/**
 * Read and verify the session on every protected request, then re-check the
 * employee in the database so a suspended/terminated account loses access
 * immediately instead of keeping a 12-hour token alive.
 */
export async function currentUser(request: FastifyRequest): Promise<SessionUser> {
  const session = decodeSession(request.cookies[SESSION_COOKIE]);
  if (!session) throw unauthenticated();

  const row = await prisma.employee.findUnique({
    where: { id: session.employeeId },
    select: { id: true, fullName: true, role: true, status: true },
  });
  if (!row || row.status !== 'ACTIVE') throw unauthenticated();

  const role = Role.safeParse(row.role);
  if (!role.success) throw unauthenticated();

  return {
    employeeId: row.id,
    role: role.data,
    fullName: row.fullName,
    expiresAt: session.expiresAt,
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
