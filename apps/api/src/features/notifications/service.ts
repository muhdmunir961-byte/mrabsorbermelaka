import { prisma } from '../../db.js';
import type { SessionUser } from '../../auth/session.js';
import { notFound } from '../../errors.js';
import { sendPushToEmployees } from '../push/service.js';

export async function listNotifications(user: SessionUser) {
  const [items, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where: { employeeId: user.employeeId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    prisma.notification.count({ where: { employeeId: user.employeeId, readAt: null } }),
  ]);
  return {
    items: items.map((row) => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      body: row.body,
      readAt: row.readAt ? row.readAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    })),
    unreadCount,
  };
}

export async function markNotificationRead(user: SessionUser, notificationId: string) {
  const updated = await prisma.notification.updateMany({
    where: { id: notificationId, employeeId: user.employeeId },
    data: { readAt: new Date() },
  });
  if (updated.count === 0) throw notFound('Notifikasi tidak dijumpai');
  return { id: notificationId, read: true };
}

export async function markAllNotificationsRead(user: SessionUser) {
  const result = await prisma.notification.updateMany({
    where: { employeeId: user.employeeId, readAt: null },
    data: { readAt: new Date() },
  });
  return { updated: result.count };
}

export async function notifyEmployees(
  employeeIds: string[],
  input: { kind: string; title: string; body: string },
): Promise<void> {
  if (employeeIds.length === 0) return;
  try {
    await prisma.notification.createMany({
      data: employeeIds.map((employeeId) => ({
        employeeId,
        kind: input.kind,
        title: input.title,
        body: input.body,
      })),
    });
  } catch (error) {
    console.warn(
      '[notifications] failed to create notifications',
      error instanceof Error ? error.message : error,
    );
  }
  // Web Push is best effort: an unreachable push service must never fail the action.
  await sendPushToEmployees(employeeIds, {
    title: input.title,
    body: input.body,
    tag: input.kind,
    url: '/',
  }).catch(() => null);
}

export async function listAnnouncements(user: SessionUser) {
  const employee = await prisma.employee.findUnique({
    where: { id: user.employeeId },
    select: { branchId: true },
  });
  const rows = await prisma.announcement.findMany({
    where: {
      OR: [{ branchId: null }, ...(employee ? [{ branchId: employee.branchId }] : [])],
    },
    include: { author: { select: { fullName: true } } },
    orderBy: { publishedAt: 'desc' },
    take: 20,
  });
  return rows.map((row) => ({
    id: row.id,
    branchId: row.branchId,
    authorName: row.author.fullName,
    title: row.title,
    body: row.body,
    publishedAt: row.publishedAt.toISOString(),
  }));
}

export async function createAnnouncement(
  user: SessionUser,
  input: { title: string; body: string; branchId?: string | null },
) {
  const row = await prisma.announcement.create({
    data: {
      branchId: input.branchId ?? null,
      authorId: user.employeeId,
      title: input.title,
      body: input.body,
    },
    include: { author: { select: { fullName: true } } },
  });
  return {
    id: row.id,
    branchId: row.branchId,
    authorName: row.author.fullName,
    title: row.title,
    body: row.body,
    publishedAt: row.publishedAt.toISOString(),
  };
}
