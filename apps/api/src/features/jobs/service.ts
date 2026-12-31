import { JobStatus } from '@mr/shared';
import { ensureRatingTokenForJob } from '../ratings/service.js';
import type {
  JobCard,
  JobTransitionInput,
  JobBoard,
  JobCreateInput,
  JobAssignInput,
  JobUpdateInput,
} from '@mr/shared';
import type { SessionUser } from '../../auth/session.js';
import { conflict, forbidden, notFound } from '../../errors.js';
import { prisma } from '../../db.js';
import { jobRepository as repo, type JobRow } from './repository.js';
import { recordAudit } from '../audit/service.js';

/** Which status changes are legal. Anything else is a bug, not a request. */
const ALLOWED_TRANSITIONS: Record<string, readonly string[]> = {
  ASSIGNED: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['BLOCKED', 'COMPLETED', 'CANCELLED'],
  BLOCKED: ['IN_PROGRESS', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

const MANAGER_ROLES: readonly string[] = ['FOREMAN', 'ADMIN_HR', 'OWNER', 'PRODUCER'];

function toCard(row: JobRow): JobCard {
  return {
    id: row.id,
    plateNumber: row.vehicle.plateNumber,
    vehicleModel: row.vehicle.model,
    serviceName: row.serviceType.name,
    estimatedMinutes: row.estimatedMinutes,
    commissionSen: row.commissionSen,
    status: JobStatus.parse(row.status),
    progressPct: row.progressPct,
    assigneeId: row.assigneeId,
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    branchCode: row.branch.code,
    customerId: row.vehicle.customer.id,
    customerName: row.vehicle.customer.name,
    customerPhone: row.vehicle.customer.phone,
    priceSen: row.priceSen,
    priority: row.priority,
    notes: row.notes,
    bay: row.bay,
  };
}

export async function getBoard(branchCode?: string): Promise<JobBoard> {
  const [assigned, inProgress, completed] = await Promise.all([
    repo.listByStatus(['ASSIGNED'], branchCode),
    repo.listByStatus(['IN_PROGRESS', 'BLOCKED'], branchCode),
    repo.listByStatus(['COMPLETED'], branchCode),
  ]);

  return {
    assigned: assigned.map(toCard),
    inProgress: inProgress.map(toCard),
    completed: completed.map(toCard),
  };
}

export async function listJobs(branchCode?: string): Promise<JobCard[]> {
  const rows = await repo.listAll(branchCode);
  return rows.map(toCard);
}

export async function createJob(user: SessionUser, input: JobCreateInput): Promise<JobCard> {
  if (!MANAGER_ROLES.includes(user.role))
    throw forbidden('Only a manager or admin can create a job');
  const [branch, service] = await Promise.all([
    prisma.branch.findUnique({ where: { code: input.branchCode } }),
    prisma.serviceType.findUnique({ where: { id: input.serviceTypeId } }),
  ]);
  if (!branch) throw notFound('Branch not found');
  if (!service) throw notFound('Service type not found');

  const plate = input.plateNumber.toUpperCase().replace(/\s+/g, ' ').trim();
  const existingVehicle = await prisma.vehicle.findUnique({ where: { plateNumber: plate } });
  let customerId: string;
  if (existingVehicle) {
    const customer = await prisma.customer.update({
      where: { id: existingVehicle.customerId },
      data: { name: input.customerName, phone: input.customerPhone ?? null },
    });
    customerId = customer.id;
  } else {
    const customer = await prisma.customer.create({
      data: { name: input.customerName, phone: input.customerPhone ?? null },
    });
    customerId = customer.id;
  }
  const vehicle = await prisma.vehicle.upsert({
    where: { plateNumber: plate },
    update: { model: input.vehicleModel, customerId },
    create: { plateNumber: plate, model: input.vehicleModel, customerId },
  });

  const row = await repo.create({
    branchId: branch.id,
    vehicleId: vehicle.id,
    serviceTypeId: service.id,
    assigneeId: input.assigneeId ?? null,
    priceSen: input.priceSen,
    commissionSen: input.commissionSen ?? service.defaultCommissionSen,
    estimatedMinutes: input.estimatedMinutes ?? service.defaultMinutes,
    priority: input.priority,
    notes: input.notes ?? null,
    bay: input.bay ?? null,
  });

  await recordAudit({
    actor: user,
    action: 'JOB_CREATED',
    entityType: 'Job',
    entityId: row.id,
    metadata: { plate, service: service.name },
  });
  return toCard(row);
}

export async function assignJob(
  user: SessionUser,
  jobId: string,
  input: JobAssignInput,
): Promise<JobCard> {
  if (!MANAGER_ROLES.includes(user.role))
    throw forbidden('Only a manager or admin can assign a job');
  const job = await repo.findById(jobId);
  if (!job) throw notFound('That job does not exist');
  if (job.status === 'COMPLETED' || job.status === 'CANCELLED') {
    throw conflict('A completed or cancelled job cannot be reassigned');
  }
  const updated = await repo.update(jobId, {
    assigneeId: input.assigneeId,
    ...(input.bay !== undefined ? { bay: input.bay } : {}),
  });
  await recordAudit({
    actor: user,
    action: 'JOB_ASSIGNED',
    entityType: 'Job',
    entityId: jobId,
    metadata: { assigneeId: input.assigneeId },
  });
  return toCard(updated);
}

export async function transitionJob(user: SessionUser, jobId: string, input: JobTransitionInput) {
  const job = await repo.findById(jobId);
  if (!job) throw notFound('That job does not exist');

  const allowed = ALLOWED_TRANSITIONS[job.status] ?? [];
  if (!allowed.includes(input.status)) {
    throw conflict(`A job in ${job.status} cannot move to ${input.status}`);
  }

  // A mechanic may only move their own work; foremen and above may move any.
  const isManager = MANAGER_ROLES.includes(user.role);
  if (!isManager && job.assigneeId !== user.employeeId) {
    throw forbidden('That job is assigned to another mechanic');
  }
  if (input.status === 'COMPLETED' && !isManager) {
    throw forbidden('Only a foreman, HR or owner can complete a job');
  }

  const now = new Date();
  const updated = await repo.update(jobId, {
    status: input.status,
    ...(input.progressPct !== undefined ? { progressPct: input.progressPct } : {}),
    ...(input.status === 'IN_PROGRESS' && !job.startedAt ? { startedAt: now } : {}),
    ...(input.status === 'COMPLETED'
      ? { completedAt: now, progressPct: input.progressPct ?? 100 }
      : {}),
  });

  await recordAudit({
    actor: user,
    action: 'JOB_TRANSITION',
    entityType: 'Job',
    entityId: jobId,
    metadata: { from: job.status, to: input.status },
  });
  if (input.status === 'COMPLETED') {
    try {
      await ensureRatingTokenForJob(jobId, user.employeeId);
    } catch (error) {
      console.warn(
        '[jobs] rating token creation failed',
        error instanceof Error ? error.message : error,
      );
    }
  }
  return toCard(updated);
}

export async function commissionToday(user: SessionUser, now = new Date()): Promise<number> {
  const startOfDay = new Date(now);
  startOfDay.setUTCHours(0, 0, 0, 0);
  return repo.commissionSince(user.employeeId, startOfDay);
}

/** Clamps admin-entered values into safe ranges (pure; used by the service + tests). */
export function normaliseServiceTypePatch(input: {
  name?: string;
  defaultMinutes?: number;
  defaultCommissionSen?: number;
}) {
  return {
    name: input.name === undefined ? undefined : input.name.trim(),
    defaultMinutes:
      input.defaultMinutes === undefined
        ? undefined
        : Math.max(5, Math.min(600, Math.round(input.defaultMinutes))),
    defaultCommissionSen:
      input.defaultCommissionSen === undefined
        ? undefined
        : Math.max(0, Math.round(input.defaultCommissionSen)),
  };
}

/** Admin: edit a service type's default minutes and commission. */
export async function updateServiceType(
  user: SessionUser,
  id: string,
  input: { name?: string; defaultMinutes?: number; defaultCommissionSen?: number },
) {
  const row = await prisma.serviceType.findUnique({ where: { id } });
  if (!row) throw notFound('Service type not found');
  const patch = normaliseServiceTypePatch(input);
  const name = patch.name ?? row.name;
  if (name.length < 2) throw conflict('Service name is too short');
  const clash = await prisma.serviceType.findFirst({ where: { name, NOT: { id } } });
  if (clash) throw conflict('Another service already uses that name');
  const updated = await prisma.serviceType.update({
    where: { id },
    data: {
      name,
      ...(patch.defaultMinutes !== undefined ? { defaultMinutes: patch.defaultMinutes } : {}),
      ...(patch.defaultCommissionSen !== undefined
        ? { defaultCommissionSen: patch.defaultCommissionSen }
        : {}),
    },
  });
  await recordAudit({
    actor: user,
    action: 'SERVICE_TYPE_UPDATED',
    entityType: 'ServiceType',
    entityId: id,
    metadata: { name, minutes: updated.defaultMinutes, commissionSen: updated.defaultCommissionSen },
  });
  return {
    id: updated.id,
    name: updated.name,
    defaultMinutes: updated.defaultMinutes,
    defaultCommissionSen: updated.defaultCommissionSen,
  };
}

export async function listServiceTypes() {
  const rows = await prisma.serviceType.findMany({ orderBy: { name: 'asc' } });
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    defaultMinutes: row.defaultMinutes,
    defaultCommissionSen: row.defaultCommissionSen,
  }));
}

export async function listCustomers() {
  const rows = await prisma.customer.findMany({
    include: { vehicles: { select: { id: true, plateNumber: true, model: true } } },
    orderBy: { name: 'asc' },
    take: 200,
  });
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    phone: row.phone,
    vehicles: row.vehicles,
  }));
}

export async function updateJob(
  user: SessionUser,
  jobId: string,
  input: JobUpdateInput,
): Promise<JobCard> {
  if (!MANAGER_ROLES.includes(user.role))
    throw forbidden('Only a manager or admin can edit a job');
  const job = await repo.findById(jobId);
  if (!job) throw notFound('That job does not exist');
  if (job.status === 'COMPLETED' || job.status === 'CANCELLED') {
    throw conflict('A completed or cancelled job cannot be edited');
  }
  if (input.serviceTypeId) {
    const svc = await prisma.serviceType.findUnique({ where: { id: input.serviceTypeId } });
    if (!svc) throw notFound('Service type not found');
  }
  // Update customer/vehicle when provided
  if (input.customerName !== undefined || input.customerPhone !== undefined) {
    await prisma.customer.update({
      where: { id: job.vehicle.customer.id },
      data: {
        ...(input.customerName !== undefined ? { name: input.customerName } : {}),
        ...(input.customerPhone !== undefined ? { phone: input.customerPhone } : {}),
      },
    });
  }
  if (input.plateNumber !== undefined || input.vehicleModel !== undefined) {
    const plate = input.plateNumber
      ? input.plateNumber.toUpperCase().replace(/\s+/g, ' ').trim()
      : job.vehicle.plateNumber;
    const clash = await prisma.vehicle.findUnique({ where: { plateNumber: plate } });
    if (clash && clash.id !== job.vehicleId)
      throw conflict('That plate number is already used by another vehicle');
    await prisma.vehicle.update({
      where: { id: job.vehicleId },
      data: {
        ...(input.plateNumber !== undefined ? { plateNumber: plate } : {}),
        ...(input.vehicleModel !== undefined ? { model: input.vehicleModel } : {}),
      },
    });
  }
  const updated = await repo.update(jobId, {
    ...(input.serviceTypeId ? { serviceTypeId: input.serviceTypeId } : {}),
    ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId } : {}),
    ...(input.priceSen !== undefined ? { priceSen: input.priceSen } : {}),
    ...(input.estimatedMinutes !== undefined ? { estimatedMinutes: input.estimatedMinutes } : {}),
    ...(input.commissionSen !== undefined ? { commissionSen: input.commissionSen } : {}),
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
    ...(input.bay !== undefined ? { bay: input.bay } : {}),
  });
  await recordAudit({ actor: user, action: 'JOB_UPDATED', entityType: 'Job', entityId: jobId });
  return toCard(updated);
}

export async function createServiceType(
  user: SessionUser,
  input: { name: string; defaultMinutes?: number; defaultCommissionSen?: number },
) {
  if (!['ADMIN_HR', 'OWNER', 'PRODUCER'].includes(user.role)) {
    throw forbidden('Only HR, owner or producer can add a service');
  }
  const name = input.name.trim();
  if (name.length < 2) throw conflict('Service name is too short');
  const clash = await prisma.serviceType.findFirst({ where: { name } });
  if (clash) throw conflict('Another service already uses that name');
  const created = await prisma.serviceType.create({
    data: {
      name,
      defaultMinutes: input.defaultMinutes ?? 60,
      defaultCommissionSen: input.defaultCommissionSen ?? 0,
    },
  });
  await recordAudit({
    actor: user,
    action: 'SERVICE_TYPE_CREATED',
    entityType: 'ServiceType',
    entityId: created.id,
    metadata: { name },
  });
  return {
    id: created.id,
    name: created.name,
    defaultMinutes: created.defaultMinutes,
    defaultCommissionSen: created.defaultCommissionSen,
  };
}

export async function deleteServiceType(user: SessionUser, id: string) {
  if (!['ADMIN_HR', 'OWNER', 'PRODUCER'].includes(user.role)) {
    throw forbidden('Only HR, owner or producer can delete a service');
  }
  const row = await prisma.serviceType.findUnique({ where: { id } });
  if (!row) throw notFound('Service type not found');
  const used = await prisma.job.count({ where: { serviceTypeId: id } });
  if (used > 0) throw conflict('This service is used by ' + used + ' job(s); rename it instead');
  await prisma.serviceType.delete({ where: { id } });
  await recordAudit({
    actor: user,
    action: 'SERVICE_TYPE_DELETED',
    entityType: 'ServiceType',
    entityId: id,
    metadata: { name: row.name },
  });
  return { ok: true, id };
}

export async function deleteJob(user: SessionUser, jobId: string) {
  if (!['ADMIN_HR', 'OWNER', 'PRODUCER'].includes(user.role)) {
    throw forbidden('Only HR, owner or producer can delete a job');
  }
  const row = await repo.findById(jobId);
  if (!row) throw notFound('Job not found');
  const usage = await prisma.stockMovement.count({ where: { jobId, delta: { lt: 0 }, reversedAt: null } });
  if (usage > 0) throw conflict('Undo or return the stock used on this job before deleting it');
  const rating = await prisma.customerRating.findFirst({ where: { jobId } });
  if (rating) throw conflict('This job already has a customer rating; keep it for records');
  await prisma.ratingToken.deleteMany({ where: { jobId } });
  await prisma.job.delete({ where: { id: jobId } });
  await recordAudit({
    actor: user,
    action: 'JOB_DELETED',
    entityType: 'Job',
    entityId: jobId,
    metadata: { plateNumber: row.vehicle.plateNumber, serviceTypeId: row.serviceTypeId },
  });
  return { ok: true, id: jobId };
}
