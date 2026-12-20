/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { AnnouncementInput } from '@mr/shared';
import { ADMIN_ROLES, currentUser, requireRole } from '../../auth/guard.js';
import { parseInput } from '../../validate.js';
import {
  createAnnouncement,
  listAnnouncements,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from './service.js';
import { recordAudit } from '../audit/service.js';

const NotificationIdParams = z.object({ notificationId: z.uuid() }).strict();

export const notificationRoutes: FastifyPluginAsync = async (app) => {
  app.get('/notifications', async (request) => {
    const user = await currentUser(request);
    return listNotifications(user);
  });

  app.patch('/notifications/:notificationId/read', async (request) => {
    const user = await currentUser(request);
    const { notificationId } = parseInput(NotificationIdParams, request.params);
    return markNotificationRead(user, notificationId);
  });

  app.post('/notifications/read-all', async (request) => {
    const user = await currentUser(request);
    return markAllNotificationsRead(user);
  });

  app.get('/announcements', async (request) => {
    const user = await currentUser(request);
    return { items: await listAnnouncements(user) };
  });

  app.post('/announcements', async (request, reply) => {
    const user = await requireRole(request, ADMIN_ROLES);
    const input = parseInput(AnnouncementInput, request.body);
    const created = await createAnnouncement(user, input);
    await recordAudit({
      actor: user,
      action: 'ANNOUNCEMENT_CREATED',
      entityType: 'Announcement',
      entityId: created.id,
      metadata: { title: created.title, branchId: created.branchId },
    });
    return reply.code(201).send(created);
  });
};
