import type { PinSetupInput } from '@mr/shared';
import { Role } from '@mr/shared';
import { prisma } from '../../db.js';
import { forbidden, notFound, unauthenticated } from '../../errors.js';
import { hashPin, verifyPin } from '../../auth/pin.js';
import type { SessionUser } from '../../auth/session.js';
import type { GoogleIdentity } from '../../auth/google.js';
import { recordAudit } from '../audit/service.js';

/**
 * Whether the signed-in employee has registered the PIN used to clock in. The
 * login screen asks for one when this is false, so a new account can record
 * attendance straight away.
 */
export async function pinState(user: SessionUser): Promise<{ hasPin: boolean }> {
  const row = await prisma.employee.findUnique({
    where: { id: user.employeeId },
    select: { pinHash: true },
  });
  if (!row) throw notFound('Akaun ini tidak dijumpai');
  return { hasPin: row.pinHash !== null };
}

/**
 * Registers or replaces the clock-in PIN. Replacing requires the current PIN, so
 * someone who finds an unlocked session cannot silently take the account over.
 */
export async function setClockPin(user: SessionUser, input: PinSetupInput): Promise<void> {
  const row = await prisma.employee.findUnique({
    where: { id: user.employeeId },
    select: { pinHash: true },
  });
  if (!row) throw notFound('Akaun ini tidak dijumpai');

  if (row.pinHash !== null && !verifyPin(input.currentPin ?? '', row.pinHash)) {
    throw unauthenticated('PIN semasa tidak sah');
  }

  await prisma.employee.update({
    where: { id: user.employeeId },
    data: { pinHash: hashPin(input.pin) },
  });
  await recordAudit({
    actor: user,
    action: 'PIN_UPDATED',
    entityType: 'Employee',
    entityId: user.employeeId,
  });
}

/**
 * Maps a verified Google identity to an existing, active employee. Only HR can
 * provision access by adding the employee's email; a Google account never creates
 * an employee record automatically.
 */
export async function loginWithGoogle(identity: GoogleIdentity): Promise<SessionUser> {
  const email = identity.email.toLowerCase();
  const select = {
    id: true,
    fullName: true,
    role: true,
    status: true,
    email: true,
    googleSub: true,
  } as const;
  const employee =
    (await prisma.employee.findUnique({ where: { googleSub: identity.sub }, select })) ??
    (await prisma.employee.findUnique({ where: { email }, select }));

  if (!employee) {
    await recordAudit({
      actor: null,
      action: 'LOGIN_DENIED',
      entityType: 'Employee',
      entityId: null,
      metadata: { reason: 'email_not_invited' },
    });
    throw forbidden('E-mel Google ini belum dijemput oleh HR. Hubungi HR.');
  }
  if (employee.status !== 'ACTIVE' && employee.status !== 'INVITED') {
    throw forbidden('Akaun pekerja ini tidak aktif. Hubungi HR.');
  }
  if (employee.email && employee.email.toLowerCase() !== email) {
    throw forbidden('E-mel Google tidak sepadan dengan rekod pekerja.');
  }
  if (employee.googleSub && employee.googleSub !== identity.sub) {
    throw forbidden('Akaun Google ini sudah dipautkan kepada identiti lain.');
  }

  const role = Role.safeParse(employee.role);
  if (!role.success) throw forbidden('Peranan pekerja tidak sah.');

  if (!employee.googleSub || employee.status === 'INVITED') {
    await prisma.employee.update({
      where: { id: employee.id },
      data: {
        googleSub: identity.sub,
        ...(employee.status === 'INVITED' ? { status: 'ACTIVE' } : {}),
        ...(identity.name && employee.fullName === 'Belum Didaftarkan'
          ? { fullName: identity.name }
          : {}),
      },
    });
  }

  await recordAudit({
    actor: { employeeId: employee.id, fullName: employee.fullName },
    action: 'LOGIN',
    entityType: 'Employee',
    entityId: employee.id,
    metadata: { provider: 'google' },
  });

  return {
    sessionId: '',
    employeeId: employee.id,
    role: role.data,
    fullName: employee.fullName,
    expiresAt: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
  };
}

/** Verify the account PIN without changing it (used for session unlock / step-up). */
export async function verifyAccountPin(user: SessionUser, pin: string): Promise<void> {
  const row = await prisma.employee.findUnique({
    where: { id: user.employeeId },
    select: { pinHash: true },
  });
  if (!row) throw notFound('Akaun ini tidak dijumpai');
  if (!row.pinHash) throw unauthenticated('PIN belum ditetapkan');
  if (!verifyPin(pin, row.pinHash)) throw unauthenticated('PIN tidak sah');
}
