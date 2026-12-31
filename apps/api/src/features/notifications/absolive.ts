/**
 * ABSO live monitor: scans the current state on every poll and raises in-app
 * notifications for the roles that must act. Each event is de-duplicated with a
 * Notification row (kind + title), so the same problem never spams twice.
 */
import { prisma } from '../../db.js';
import { workDateFor } from '../../time.js';
import { notifyEmployees } from './service.js';

async function recipients(roles: string[]): Promise<string[]> {
  const rows = await prisma.employee.findMany({
    where: { role: { in: roles }, status: 'ACTIVE' },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

async function alreadySent(employeeIds: string[], kind: string, title: string): Promise<string[]> {
  if (employeeIds.length === 0) return [];
  const since = new Date(Date.now() - 12 * 3600_000);
  const existing = await prisma.notification.findMany({
    where: { employeeId: { in: employeeIds }, kind, title, createdAt: { gte: since } },
    select: { employeeId: true },
  });
  return [...new Set(existing.map((r) => r.employeeId))];
}

async function sendOnce(
  roles: string[],
  input: { kind: string; title: string; body: string },
): Promise<number> {
  const people = await recipients(roles);
  const done = await alreadySent(people, input.kind, input.title);
  const target = people.filter((id) => !done.includes(id));
  await notifyEmployees(target, input);
  return target.length;
}

export async function runAbsoLiveScan(): Promise<{ sent: number }> {
  let sent = 0;
  const today = workDateFor();

  // 1) Low stock at any branch -> Owner / Producer.
  const lowStock = await prisma.stockLevel.findMany({
    where: { item: { minLevel: { gt: 0 } } },
    include: { item: true, branch: { select: { code: true, name: true } } },
  });
  for (const row of lowStock) {
    if (row.quantity > row.item.minLevel) continue;
    sent += await sendOnce(['OWNER', 'PRODUCER'], {
      kind: 'ABSO_STOCK_LOW',
      title: `Stok rendah: ${row.item.name} (${row.branch.name})`,
      body: `Baki ${row.quantity} ${row.item.unit}, minimum ${row.item.minLevel}. Stok cawangan ${row.branch.code}.`,
    });
  }

  // 2) Pending leave / MC approvals -> Admin/HR/Owner.
  const pending = await prisma.leaveRequest.count({ where: { status: 'PENDING' } });
  if (pending > 0) {
    sent += await sendOnce(['ADMIN_HR', 'OWNER'], {
      kind: 'ABSO_PENDING_APPROVAL',
      title: `${pending} request(s) awaiting approval`,
      body: 'Open the Documents / Approvals page to review and approve.',
    });
  }

  // 3) Customer appointment requests awaiting confirmation.
  const apptReq = await prisma.appointment.count({
    where: { source: 'CUSTOMER', status: 'BOOKED', scheduledAt: { gte: today } },
  });
  if (apptReq > 0) {
    sent += await sendOnce(['ADMIN_HR', 'OWNER', 'FOREMAN'], {
      kind: 'ABSO_APPOINTMENT_REQUEST',
      title: `${apptReq} customer appointment request(s)`,
      body: 'A customer requested an appointment via the rating page. Check Workshop Operations.',
    });
  }

  // 4) Jobs blocked / stuck -> Foreman + Owner.
  const blocked = await prisma.job.findMany({
    where: { status: 'BLOCKED' },
    include: { vehicle: { select: { plateNumber: true } } },
    take: 10,
  });
  for (const job of blocked) {
    sent += await sendOnce(['FOREMAN', 'OWNER'], {
      kind: 'ABSO_JOB_BLOCKED',
      title: `Job tersekat: ${job.vehicle.plateNumber}`,
      body: 'This job is marked blocked. Check the cause and continue.',
    });
  }

  // 5) New low-star reviews (1-2 stars) -> Owner/Admin.
  const since = new Date(Date.now() - 24 * 3600_000);
  const badReviews = await prisma.branchReview.findMany({
    where: { stars: { lte: 2 }, createdAt: { gte: since } },
    include: { branch: { select: { name: true } } },
    take: 5,
  });
  for (const r of badReviews) {
    sent += await sendOnce(['OWNER', 'ADMIN_HR'], {
      kind: 'ABSO_LOW_RATING',
      title: `Rating rendah (${r.stars}★) di ${r.branch.name}`,
      body: r.feedback ?? 'A customer left a low rating. Review it and contact the customer.',
    });
  }

  return { sent };
}
