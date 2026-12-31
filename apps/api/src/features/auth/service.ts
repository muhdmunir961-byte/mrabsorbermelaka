import type { PinSetupInput } from '@mr/shared';
import { Role } from '@mr/shared';
import { prisma } from '../../db.js';
import { forbidden, notFound, unauthenticated } from '../../errors.js';
import { hashPin, verifyPin } from '../../auth/pin.js';
import type { SessionUser } from '../../auth/session.js';
import type { GoogleIdentity } from '../../auth/google.js';
import { recordAudit } from '../audit/service.js';
import { blindIndex, encryptField, encryptSen } from '../../crypto/field.js';
import { consumeInvite, findActiveInvite, parseLinkRoles } from '../invites/service.js';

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
  if (!row) throw notFound('This account was not found');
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
  if (!row) throw notFound('This account was not found');

  if (row.pinHash !== null && !verifyPin(input.currentPin ?? '', row.pinHash)) {
    throw unauthenticated('The current PIN is not valid');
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
 * Creates a brand-new employee record from a valid invite link. The role is a
 * placeholder (STAFF) until the person chooses it on the join screen, so
 * `roleChosenAt` stays null and the UI asks before anything else.
 */
async function createEmployeeFromInvite(
  identity: GoogleIdentity,
  inviteToken: string,
): Promise<SessionUser | null> {
  const invite = await findActiveInvite(inviteToken);
  if (!invite) return null;
  const branch = await prisma.branch.findUnique({ where: { code: invite.branchCode } });
  if (!branch) return null;
  const roles = parseLinkRoles(invite.roleChoices);
  if (roles.length === 0) return null;
  const consumed = await consumeInvite(invite.id);
  if (!consumed) return null;

  const email = identity.email.toLowerCase();
  const phone = `+60${String(Math.floor(100000000 + Math.random() * 899999999))}`;
  const placeholderIc = `000000-00-${phone.slice(-6)}`;
  const name = (identity.name ?? email.split('@')[0] ?? 'New employee').trim().slice(0, 120);
  const created = await prisma.employee.create({
    data: {
      fullName: name.length >= 3 ? name : 'New employee',
      phone,
      email,
      googleSub: identity.sub,
      role: 'STAFF',
      status: 'ACTIVE',
      branchId: branch.id,
      joinedOn: new Date(),
      maritalStatus: 'Not updated yet',
      emergencyContactName: 'Not updated yet',
      identityCardEnc: encryptField(placeholderIc),
      identityCardIndex: blindIndex(placeholderIc),
      addressEnc: encryptField('Not updated yet'),
      emergencyContactPhoneEnc: encryptField(phone),
      baseSalaryEnc: encryptSen(0),
      hourlyRateEnc: encryptSen(0),
      inviteId: invite.id,
      roleChosenAt: null,
    },
    select: { id: true, fullName: true, role: true },
  });
  await recordAudit({
    actor: { employeeId: created.id, fullName: created.fullName },
    action: 'EMPLOYEE_CREATED',
    entityType: 'Employee',
    entityId: created.id,
    metadata: { via: 'invite_link', inviteId: invite.id, offeredRoles: roles },
  });
  return {
    sessionId: '',
    employeeId: created.id,
    role: Role.parse(created.role),
    fullName: created.fullName,
    expiresAt: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
  };
}

/** Whether the signed-in employee still has to choose their own role. */
export async function roleChoiceState(
  user: SessionUser,
): Promise<{ needsRole: boolean; roleChoices: string[] }> {
  const row = await prisma.employee.findUnique({
    where: { id: user.employeeId },
    select: { roleChosenAt: true, inviteId: true },
  });
  if (!row) throw notFound('This account was not found');
  if (row.roleChosenAt !== null || !row.inviteId) return { needsRole: false, roleChoices: [] };
  const invite = await prisma.inviteLink.findUnique({ where: { id: row.inviteId } });
  if (!invite) return { needsRole: false, roleChoices: [] };
  return { needsRole: true, roleChoices: parseLinkRoles(invite.roleChoices) };
}

/**
 * The person picked their own role from the invite link's menu. The role is
 * written once; a second call is refused so nobody can upgrade themselves later.
 */
export async function chooseRole(user: SessionUser, roleInput: string): Promise<{ role: string }> {
  const state = await roleChoiceState(user);
  if (!state.needsRole) throw forbidden('Your role is already set.');
  const allowed = state.roleChoices;
  const role = roleInput.toUpperCase();
  if (!allowed.includes(role)) {
    throw forbidden('This invite link does not offer that role.');
  }
  await prisma.employee.update({
    where: { id: user.employeeId },
    data: { role, roleChosenAt: new Date() },
  });
  await recordAudit({
    actor: user,
    action: 'ROLE_CHOSEN',
    entityType: 'Employee',
    entityId: user.employeeId,
    metadata: { role },
  });
  return { role };
}

/**
 * Maps a verified Google identity to an existing, active employee. Only HR can
 * provision access by adding the employee's email; a Google account never creates
 * an employee record automatically.
 */
export async function loginWithGoogle(
  identity: GoogleIdentity,
  inviteToken?: string | null,
): Promise<SessionUser> {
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
    // A valid invite link lets a brand-new Google account create its own record:
    // the person then picks their role, sets a PIN and enrols their face.
    if (inviteToken) {
      const created = await createEmployeeFromInvite(identity, inviteToken);
      if (created) return created;
    }
    await recordAudit({
      actor: null,
      action: 'LOGIN_DENIED',
      entityType: 'Employee',
      entityId: null,
      metadata: { reason: 'email_not_invited' },
    });
    throw forbidden('This Google account has no invite. Ask for an invite link.');
  }
  if (employee.status !== 'ACTIVE' && employee.status !== 'INVITED') {
    throw forbidden('This employee account is not active. Contact HR.');
  }
  if (employee.email && employee.email.toLowerCase() !== email) {
    throw forbidden('This Google email does not match the employee record.');
  }
  if (employee.googleSub && employee.googleSub !== identity.sub) {
    throw forbidden('This Google account is already linked to another identity.');
  }

  const role = Role.safeParse(employee.role);
  if (!role.success) throw forbidden('The employee role is invalid.');

  if (!employee.googleSub || employee.status === 'INVITED') {
    await prisma.employee.update({
      where: { id: employee.id },
      data: {
        googleSub: identity.sub,
        ...(employee.status === 'INVITED' ? { status: 'ACTIVE' } : {}),
        ...(identity.name && employee.fullName === 'Not registered'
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
  if (!row) throw notFound('This account was not found');
  if (!row.pinHash) throw unauthenticated('No PIN has been set yet');
  if (!verifyPin(pin, row.pinHash)) throw unauthenticated('The PIN is not valid');
}
