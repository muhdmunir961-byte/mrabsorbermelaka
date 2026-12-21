import {
  normalizeMalaysianPhone,
  BranchCode,
  EmploymentStatus,
  LeaveType,
  RequestStatus,
  Role as RoleSchema,
} from '@mr/shared';
import type {
  EmployeeDirectoryQuery,
  EmployeeProfileView,
  EmployeeSummary,
  EmploymentStatusInput,
  Page,
} from '@mr/shared';
import { revokeAllSessions, type SessionUser } from '../../auth/session.js';
import { ADMIN_ROLES } from '../../auth/guard.js';
import { decryptField, blindIndex, encryptField, encryptSen } from '../../crypto/field.js';
import { conflict, forbidden, notFound, validationFailed } from '../../errors.js';
import { employeeRepository as repo } from './repository.js';
import { prisma } from '../../db.js';
import { recordAudit } from '../audit/service.js';

export async function listDirectory(query: EmployeeDirectoryQuery): Promise<Page<EmployeeSummary>> {
  const { total, rows } = await repo.list(query);
  return {
    items: rows.map((row) => ({
      id: row.id,
      fullName: row.fullName,
      role: RoleSchema.parse(row.role),
      branchCode: BranchCode.parse(row.branch.code),
      status: EmploymentStatus.parse(row.status),
      avatarUrl: row.avatarUrl,
      phone: row.phone,
      email: row.email,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total,
  };
}

export async function getProfile(
  user: SessionUser,
  employeeId: string,
): Promise<EmployeeProfileView> {
  const isSelf = user.employeeId === employeeId;
  const canSeeOthers =
    user.role === 'ADMIN_HR' || user.role === 'OWNER' || user.role === 'PRODUCER';
  if (!isSelf && !canSeeOthers) {
    throw forbidden('You may only view your own profile');
  }

  const employee = await repo.findProfile(employeeId);
  if (!employee) throw notFound('That employee does not exist');

  const now = new Date();
  const year = now.getFullYear();

  const [
    balance,
    attendanceRatePct,
    jobsCompleted,
    mcDaysThisYear,
    commissionThisMonthSen,
    documents,
    recentLeave,
  ] = await Promise.all([
    repo.findLeaveBalance(employeeId, year),
    repo.attendanceRate(employeeId),
    repo.jobsCompleted(employeeId),
    repo.mcDays(year, employeeId),
    repo.commissionInMonth(employeeId, year, now.getMonth() + 1),
    repo.documents(employeeId),
    repo.recentLeave(employeeId),
  ]);

  const leaveRemainingDays = balance
    ? balance.entitlementDays - balance.usedDays - balance.pendingDays
    : employee.leaveEntitlementDays;

  return {
    id: employee.id,
    fullName: employee.fullName,
    role: RoleSchema.parse(employee.role),
    branchCode: BranchCode.parse(employee.branch.code),
    status: EmploymentStatus.parse(employee.status),
    avatarUrl: employee.avatarUrl,
    phone: employee.phone,
    email: employee.email,
    // Personal fields are stored encrypted; they are decrypted only here, on the
    // one route that is allowed to show them.
    identityCardNumber: decryptField(employee.identityCardEnc),
    address: decryptField(employee.addressEnc),
    emergencyContactName: employee.emergencyContactName,
    emergencyContactPhone: employee.emergencyContactPhoneEnc
      ? decryptField(employee.emergencyContactPhoneEnc)
      : '',
    maritalStatus: employee.maritalStatus,
    joinedOn: employee.joinedOn.toISOString().slice(0, 10),
    employmentStatus: EmploymentStatus.parse(employee.status),
    leaveRemainingDays,
    stats: { attendanceRatePct, jobsCompleted, mcDaysThisYear, commissionThisMonthSen },
    documents: documents.map((doc) => ({
      id: doc.id,
      kind: doc.kind,
      mimeType: doc.mimeType,
      sizeBytes: doc.sizeBytes,
      createdAt: doc.createdAt.toISOString(),
    })),
    recentLeave: recentLeave.map((row) => ({
      id: row.id,
      type: LeaveType.parse(row.type),
      status: RequestStatus.parse(row.status),
      startDate: row.startDate.toISOString().slice(0, 10),
      endDate: row.endDate.toISOString().slice(0, 10),
      days: row.days,
    })),
  };
}

/**
 * Who may change whose record. An ADMIN_HR runs the floor day to day, but an
 * OWNER outranks them: without this an HR admin could suspend or rename the owner
 * and take the account over.
 */
export function assertMayManage(
  actor: SessionUser,
  target: { id: string; role: 'STAFF' | 'FOREMAN' | 'ADMIN_HR' | 'OWNER' | 'PRODUCER' },
): void {
  if (!ADMIN_ROLES.includes(actor.role)) throw forbidden();
  if (target.role === 'PRODUCER' && actor.role !== 'PRODUCER') {
    throw forbidden('Hanya PRODUCER boleh mengubah rekod PRODUCER');
  }
  if (target.role === 'OWNER' && actor.role !== 'OWNER' && actor.role !== 'PRODUCER') {
    throw forbidden('Hanya OWNER atau PRODUCER boleh mengubah rekod OWNER');
  }
}

/** Roles an actor is allowed to hand out. ADMIN_HR may not mint another OWNER. */
export function assertMayAssignRole(
  actor: SessionUser,
  role: 'STAFF' | 'FOREMAN' | 'ADMIN_HR' | 'OWNER' | 'PRODUCER',
): void {
  if (!ADMIN_ROLES.includes(actor.role)) throw forbidden();
  if (role === 'PRODUCER' && actor.role !== 'PRODUCER') {
    throw forbidden('Hanya PRODUCER boleh melantik PRODUCER');
  }
  if (
    (role === 'OWNER' || role === 'ADMIN_HR') &&
    actor.role !== 'OWNER' &&
    actor.role !== 'PRODUCER'
  ) {
    throw forbidden('Hanya OWNER atau PRODUCER boleh mencipta akaun ADMIN_HR atau OWNER');
  }
}

export async function changeEmploymentStatus(
  approver: SessionUser,
  employeeId: string,
  input: EmploymentStatusInput,
): Promise<{ id: string; status: string }> {
  if (input.status === 'ACTIVE' || input.status === 'INVITED') {
    throw conflict('Only suspension or termination is supported by this endpoint');
  }
  const nextStatus = input.status;

  const current = await repo.findStatus(employeeId);
  if (!current) throw notFound('That employee does not exist');

  assertMayManage(approver, { id: employeeId, role: RoleSchema.parse(current.role) });

  if (current.status !== 'ACTIVE' && current.status !== 'INVITED') {
    throw conflict(`That employee is already ${current.status.toLowerCase()}`);
  }

  // Nobody should be able to lock themselves out of administration.
  if (employeeId === approver.employeeId) {
    throw forbidden('You cannot change your own employment status');
  }

  const fromStatus = current.status === 'INVITED' ? 'INVITED' : 'ACTIVE';
  const changed = await repo.changeStatus(employeeId, fromStatus, nextStatus);
  if (!changed) throw conflict('That employee changed status a moment ago; reload and retry');

  // Suspension/termination ends every active session immediately.
  await revokeAllSessions(employeeId);

  await recordAudit({
    actor: approver,
    action: 'EMPLOYEE_STATUS_CHANGED',
    entityType: 'Employee',
    entityId: employeeId,
    metadata: { status: input.status, reason: input.reason },
  });
  return { id: employeeId, status: input.status };
}

/**
 * Corrects a misspelled or outdated name. Kept here so the rule that only
 * HR/owner may edit an employee record lives with the rest of the employee rules.
 */
export async function updateEmployeeEmail(
  actor: SessionUser,
  employeeId: string,
  email: string,
): Promise<{ id: string; email: string | null }> {
  const target = await repo.findStatus(employeeId);
  if (!target) throw notFound('That employee does not exist');
  assertMayManage(actor, { id: employeeId, role: RoleSchema.parse(target.role) });
  const normalised = email.trim().toLowerCase();
  const clash = await repo.findByEmail(normalised);
  if (clash && clash.id !== employeeId) {
    throw conflict('E-mel ini sudah digunakan oleh pekerja lain');
  }
  const updated = await repo.updateEmail(employeeId, normalised);
  await recordAudit({
    actor,
    action: 'EMPLOYEE_EMAIL_UPDATED',
    entityType: 'Employee',
    entityId: employeeId,
  });
  return updated;
}

export async function renameEmployee(
  actor: SessionUser,
  employeeId: string,
  fullName: string,
): Promise<{ id: string; fullName: string }> {
  const target = await repo.findStatus(employeeId);
  if (!target) throw notFound('That employee does not exist');
  assertMayManage(actor, { id: employeeId, role: RoleSchema.parse(target.role) });

  const name = fullName.trim().replace(/\s+/g, ' ');
  if (name.length < 3) {
    throw validationFailed([{ path: 'fullName', message: 'Nama terlalu pendek' }]);
  }
  if (name.length > 120) {
    throw validationFailed([{ path: 'fullName', message: 'Nama terlalu panjang' }]);
  }

  const updated = await repo.rename(employeeId, name);
  await recordAudit({
    actor,
    action: 'EMPLOYEE_RENAMED',
    entityType: 'Employee',
    entityId: employeeId,
  });
  return updated;
}

/**
 * Creates an employee from a phone, a name and a role, so HR can onboard someone
 * without the web app. Identity number, address and salary are written as
 * placeholders because the schema requires them; HR fills them in afterwards.
 */
export async function createEmployee(
  actor: SessionUser,
  input: {
    phone?: string;
    fullName?: string;
    email?: string | null;
    role: 'STAFF' | 'FOREMAN' | 'ADMIN_HR' | 'OWNER' | 'PRODUCER';
    branchCode: 'MELAKA_UTAMA' | 'AYER_KEROH' | 'SUNGAI_UDANG';
  },
): Promise<{ id: string; fullName: string; phone: string; role: string }> {
  assertMayAssignRole(actor, input.role);

  const name = (input.fullName ?? input.email ?? 'Belum Didaftarkan').trim().replace(/\s+/g, ' ');
  if (name.length < 3) {
    throw validationFailed([{ path: 'fullName', message: 'Nama terlalu pendek' }]);
  }
  if (name.length > 120) {
    throw validationFailed([{ path: 'fullName', message: 'Nama terlalu panjang' }]);
  }

  const phone = input.phone ?? `+60${String(Math.floor(100000000 + Math.random() * 899999999))}`;
  const existing = await repo.findByPhone(phone);
  if (existing) {
    throw conflict(`Nombor ${phone} sudah didaftarkan untuk ${existing.fullName}`);
  }
  if (input.email) {
    const emailClash = await repo.findByEmail(input.email.toLowerCase());
    if (emailClash) throw conflict('E-mel ini sudah digunakan oleh pekerja lain');
  }

  const branch = await repo.findBranchByCode(input.branchCode);
  if (!branch) throw notFound(`Cawangan ${input.branchCode} tidak wujud`);

  // Unique placeholder so the blind index does not collide between new records.
  const placeholderIc = `000000-00-${phone.slice(-6)}`;
  const identityCardIndex = blindIndex(placeholderIc);
  const clash = await repo.findByIdentityIndex(identityCardIndex);
  if (clash) {
    throw conflict(
      'Rekod placeholder bertembung; daftar pekerja ini melalui web dengan IC sebenar',
    );
  }

  const created = await repo.create({
    fullName: name,
    phone,
    email: input.email ? input.email.toLowerCase() : null,
    role: input.role,
    branchId: branch.id,
    status: input.email && !input.phone ? 'INVITED' : 'ACTIVE',
    joinedOn: new Date(),
    maritalStatus: 'Belum Dikemaskini',
    emergencyContactName: 'Belum Dikemaskini',
    identityCardEnc: encryptField(placeholderIc),
    identityCardIndex,
    addressEnc: encryptField('Belum Dikemaskini'),
    emergencyContactPhoneEnc: encryptField(phone),
    baseSalaryEnc: encryptSen(0),
    hourlyRateEnc: encryptSen(0),
  });
  await recordAudit({
    actor,
    action: 'EMPLOYEE_CREATED',
    entityType: 'Employee',
    entityId: created.id,
    metadata: { role: input.role, branchCode: input.branchCode },
  });
  return created;
}

export async function updateEmployeeProfile(
  actor: SessionUser,
  employeeId: string,
  input: {
    fullName?: string;
    phone?: string;
    email?: string | null;
    identityCardNumber?: string;
    address?: string;
    emergencyContactName?: string;
    emergencyContactPhone?: string;
    maritalStatus?: string;
    baseSalarySen?: number;
    hourlyRateSen?: number;
  },
): Promise<{ id: string }> {
  const target = await repo.findStatus(employeeId);
  if (!target) throw notFound('That employee does not exist');
  assertMayManage(actor, { id: employeeId, role: RoleSchema.parse(target.role) });

  const data: Record<string, unknown> = {};
  if (input.fullName !== undefined) {
    const name = input.fullName.trim().replace(/\s+/g, ' ');
    if (name.length < 3)
      throw validationFailed([{ path: 'fullName', message: 'Nama terlalu pendek' }]);
    data.fullName = name;
  }
  if (input.phone !== undefined) {
    const clash = await repo.findByPhone(input.phone);
    if (clash && clash.id !== employeeId) throw conflict('Nombor telefon ini sudah digunakan');
    data.phone = input.phone;
  }
  if (input.email !== undefined) {
    if (input.email === null) {
      data.email = null;
      data.googleSub = null;
    } else {
      const email = input.email.trim().toLowerCase();
      const clash = await repo.findByEmail(email);
      if (clash && clash.id !== employeeId) throw conflict('E-mel ini sudah digunakan');
      data.email = email;
      data.googleSub = null;
    }
  }
  if (input.identityCardNumber !== undefined) {
    const index = blindIndex(input.identityCardNumber);
    const clash = await repo.findByIdentityIndex(index);
    if (clash && clash.id !== employeeId) throw conflict('Nombor IC ini sudah digunakan');
    data.identityCardEnc = encryptField(input.identityCardNumber);
    data.identityCardIndex = index;
  }
  if (input.address !== undefined) data.addressEnc = encryptField(input.address);
  if (input.emergencyContactName !== undefined)
    data.emergencyContactName = input.emergencyContactName;
  if (input.emergencyContactPhone !== undefined) {
    data.emergencyContactPhoneEnc = encryptField(input.emergencyContactPhone);
  }
  if (input.maritalStatus !== undefined) data.maritalStatus = input.maritalStatus;
  if (input.baseSalarySen !== undefined) data.baseSalaryEnc = encryptSen(input.baseSalarySen);
  if (input.hourlyRateSen !== undefined) data.hourlyRateEnc = encryptSen(input.hourlyRateSen);

  const updated = await repo.updateProfile(employeeId, data);
  await recordAudit({
    actor,
    action: 'EMPLOYEE_PROFILE_UPDATED',
    entityType: 'Employee',
    entityId: employeeId,
    metadata: { fields: Object.keys(input) },
  });
  return updated;
}

export async function updateEmployeeAdmin(
  actor: SessionUser,
  employeeId: string,
  input: {
    fullName?: string;
    phone?: string;
    email?: string | null;
    role?: 'STAFF' | 'FOREMAN' | 'ADMIN_HR' | 'OWNER' | 'PRODUCER';
    branchCode?: 'MELAKA_UTAMA' | 'AYER_KEROH' | 'SUNGAI_UDANG';
    status?: 'ACTIVE' | 'INVITED' | 'SUSPENDED' | 'TERMINATED';
  },
) {
  const current = await repo.findStatus(employeeId);
  if (!current) throw notFound('That employee does not exist');
  assertMayManage(actor, { id: employeeId, role: RoleSchema.parse(current.role) });
  if (input.role) {
    assertMayAssignRole(actor, input.role);
    if (employeeId === actor.employeeId && input.role !== current.role) {
      throw forbidden('You cannot change your own role');
    }
  }
  let branchId: string | undefined;
  if (input.branchCode) {
    const branch = await repo.findBranchByCode(input.branchCode);
    if (!branch) throw notFound(`Cawangan ${input.branchCode} tidak wujud`);
    branchId = branch.id;
  }
  if (input.email) {
    const normalized = input.email.toLowerCase();
    const clash = await repo.findByEmail(normalized);
    if (clash && clash.id !== employeeId)
      throw conflict('E-mel ini sudah digunakan oleh pekerja lain');
  }
  if (input.phone) {
    const normalized = normalizeMalaysianPhone(input.phone);
    if (!/^\+60[0-9]{8,10}$/.test(normalized)) {
      throw validationFailed([{ path: 'phone', message: 'Nombor telefon tidak sah' }]);
    }
    const clash = await repo.findByPhone(normalized);
    if (clash && clash.id !== employeeId) throw conflict('Nombor telefon ini sudah digunakan');
    input.phone = normalized;
  }
  const updated = await prisma.employee.update({
    where: { id: employeeId },
    data: {
      ...(input.fullName ? { fullName: input.fullName } : {}),
      ...(input.phone ? { phone: input.phone } : {}),
      ...(input.email !== undefined
        ? {
            email: input.email ? input.email.toLowerCase() : null,
            ...(input.email === null ? { googleSub: null } : {}),
          }
        : {}),
      ...(input.role ? { role: input.role } : {}),
      ...(branchId ? { branchId } : {}),
      ...(input.status ? { status: input.status } : {}),
    },
    select: {
      id: true,
      fullName: true,
      phone: true,
      email: true,
      role: true,
      status: true,
      branch: { select: { code: true } },
    },
  });
  // Security: deactivation/termination or role change must immediately end
  // existing sessions, not wait up to 12 hours for the token to expire.
  if (input.status && input.status !== 'ACTIVE' && input.status !== 'INVITED') {
    await revokeAllSessions(employeeId);
  } else if (input.role) {
    await revokeAllSessions(employeeId);
  }
  await recordAudit({
    actor,
    action: 'EMPLOYEE_ADMIN_UPDATED',
    entityType: 'Employee',
    entityId: employeeId,
    metadata: {
      role: input.role ?? null,
      branchCode: input.branchCode ?? null,
      status: input.status ?? null,
    },
  });
  return updated;
}
