import type { AppointmentInput, AppointmentStatusInput, AppointmentUpdateInput } from '@mr/shared';
import type { SessionUser } from '../../auth/session.js';
import { prisma } from '../../db.js';
import { forbidden, notFound } from '../../errors.js';
import { recordAudit } from '../audit/service.js';

const MANAGER_ROLES: readonly string[] = ['FOREMAN', 'ADMIN_HR', 'OWNER', 'PRODUCER'];

function toView(row: {
  id: string;
  customerName: string;
  phone: string | null;
  plateNumber: string;
  vehicleModel: string;
  serviceName: string;
  scheduledAt: Date;
  status: string;
  bay: string | null;
  notes: string | null;
  branch: { code: string };
}) {
  return {
    id: row.id,
    customerName: row.customerName,
    phone: row.phone,
    plateNumber: row.plateNumber,
    vehicleModel: row.vehicleModel,
    serviceName: row.serviceName,
    scheduledAt: row.scheduledAt.toISOString(),
    status: row.status,
    bay: row.bay,
    notes: row.notes,
    branchCode: row.branch.code,
  };
}

export async function listAppointments(
  from?: string,
  to?: string,
  user?: { employeeId: string; role: string },
) {
  let branchIds: string[] | null = null;
  if (user && !['ADMIN_HR', 'OWNER', 'PRODUCER', 'FOREMAN'].includes(user.role)) {
    const { prisma } = await import('../../db.js');
    const me = await prisma.employee.findUnique({
      where: { id: user.employeeId },
      select: { branchId: true },
    });
    branchIds = me ? [me.branchId] : [];
  }
  const rows = await prisma.appointment.findMany({
    where: {
      ...(branchIds ? { branchId: { in: branchIds } } : {}),
      ...(from || to
        ? {
            scheduledAt: {
              ...(from ? { gte: new Date(from) } : {}),
              ...(to ? { lte: new Date(to) } : {}),
            },
          }
        : {}),
    },
    include: { branch: { select: { code: true } } },
    orderBy: { scheduledAt: 'asc' },
    take: 200,
  });
  return rows.map(toView);
}

export async function createAppointment(user: SessionUser, input: AppointmentInput) {
  const branch = await prisma.branch.findUnique({ where: { code: input.branchCode } });
  if (!branch) throw notFound('Branch not found');
  const row = await prisma.appointment.create({
    data: {
      branchId: branch.id,
      customerName: input.customerName,
      phone: input.phone ?? null,
      plateNumber: input.plateNumber.toUpperCase(),
      vehicleModel: input.vehicleModel,
      serviceName: input.serviceName,
      scheduledAt: new Date(input.scheduledAt),
      bay: input.bay ?? null,
      notes: input.notes ?? null,
    },
    include: { branch: { select: { code: true } } },
  });
  await recordAudit({
    actor: user,
    action: 'APPOINTMENT_CREATED',
    entityType: 'Appointment',
    entityId: row.id,
    metadata: { plate: row.plateNumber, branch: input.branchCode },
  });
  return toView(row);
}

export async function updateAppointmentStatus(
  user: SessionUser,
  appointmentId: string,
  input: AppointmentStatusInput,
) {
  if (!MANAGER_ROLES.includes(user.role)) throw forbidden('Only a manager can change an appointment');
  const existing = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!existing) throw notFound('Appointment not found');
  const row = await prisma.appointment.update({
    where: { id: appointmentId },
    data: { status: input.status },
    include: { branch: { select: { code: true } } },
  });
  await recordAudit({
    actor: user,
    action: 'APPOINTMENT_STATUS',
    entityType: 'Appointment',
    entityId: appointmentId,
    metadata: { status: input.status },
  });
  return toView(row);
}

export async function updateAppointment(
  user: SessionUser,
  appointmentId: string,
  input: AppointmentUpdateInput,
) {
  if (!MANAGER_ROLES.includes(user.role)) throw forbidden('Only a manager can change an appointment');
  const existing = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!existing) throw notFound('Appointment not found');
  const row = await prisma.appointment.update({
    where: { id: appointmentId },
    data: {
      ...input,
      ...(input.plateNumber ? { plateNumber: input.plateNumber.toUpperCase() } : {}),
      ...(input.scheduledAt ? { scheduledAt: new Date(input.scheduledAt) } : {}),
    },
    include: { branch: { select: { code: true } } },
  });
  await recordAudit({
    actor: user,
    action: 'APPOINTMENT_UPDATED',
    entityType: 'Appointment',
    entityId: appointmentId,
  });
  return toView(row);
}

export async function deleteAppointment(user: SessionUser, appointmentId: string) {
  if (!MANAGER_ROLES.includes(user.role)) throw forbidden('Only a manager can delete an appointment');
  const existing = await prisma.appointment.findUnique({ where: { id: appointmentId } });
  if (!existing) throw notFound('Appointment not found');
  await prisma.appointment.delete({ where: { id: appointmentId } });
  await recordAudit({
    actor: user,
    action: 'APPOINTMENT_DELETED',
    entityType: 'Appointment',
    entityId: appointmentId,
    metadata: { plateNumber: existing.plateNumber },
  });
  return { ok: true, id: appointmentId };
}
