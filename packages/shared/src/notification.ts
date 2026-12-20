import { z } from 'zod';

export const NotificationItem = z.object({
  id: z.uuid(),
  kind: z.string(),
  title: z.string(),
  body: z.string(),
  readAt: z.iso.datetime({ offset: true }).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type NotificationItem = z.infer<typeof NotificationItem>;

export const NotificationList = z.object({
  items: z.array(NotificationItem),
  unreadCount: z.int().nonnegative(),
});
export type NotificationList = z.infer<typeof NotificationList>;

export const AnnouncementItem = z.object({
  id: z.uuid(),
  branchId: z.uuid().nullable(),
  authorName: z.string(),
  title: z.string(),
  body: z.string(),
  publishedAt: z.iso.datetime({ offset: true }),
});
export type AnnouncementItem = z.infer<typeof AnnouncementItem>;

export const AnnouncementInput = z
  .object({
    title: z.string().trim().min(3).max(160),
    body: z.string().trim().min(3).max(2000),
    branchId: z.uuid().nullable().optional(),
  })
  .strict();
export type AnnouncementInput = z.infer<typeof AnnouncementInput>;

export const AuditEventItem = z.object({
  id: z.uuid(),
  actorId: z.uuid().nullable(),
  actorName: z.string().nullable(),
  action: z.string(),
  entityType: z.string(),
  entityId: z.string().nullable(),
  metadata: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type AuditEventItem = z.infer<typeof AuditEventItem>;
