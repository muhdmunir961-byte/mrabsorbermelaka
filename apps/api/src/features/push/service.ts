import * as webpush from 'web-push';
import type { SessionUser } from '../../auth/session.js';
import { prisma } from '../../db.js';
import { forbidden, notFound } from '../../errors.js';
import { readSetting, setSetting } from '../settings/service.js';
import { recordAudit } from '../audit/service.js';

export interface PushKeys {
  p256dh: string;
  auth: string;
}

export interface PushSubscriptionInput {
  endpoint: string;
  keys: PushKeys;
}

/** Reads the VAPID config, generating and storing a key pair the first time. */
export async function ensureVapid(): Promise<{ publicKey: string; privateKey: string; subject: string }> {
  let publicKey = await readSetting('push.publicKey');
  let privateKey = await readSetting('push.privateKey');
  if (!publicKey || !privateKey) {
    const keys = webpush.generateVAPIDKeys();
    publicKey = keys.publicKey;
    privateKey = keys.privateKey;
    await prisma.appSetting.upsert({
      where: { key: 'push.publicKey' },
      update: { value: publicKey },
      create: { key: 'push.publicKey', value: publicKey },
    });
    await prisma.appSetting.upsert({
      where: { key: 'push.privateKey' },
      update: { value: privateKey },
      create: { key: 'push.privateKey', value: privateKey },
    });
  }
  const subject =
    (await readSetting('push.subject')) ?? 'mailto:admin@mrabsorbermelaka.biz.id';
  return { publicKey, privateKey, subject };
}

/** Public key for the browser to subscribe with (any signed-in employee). */
export async function getPublicKey(): Promise<{ publicKey: string }> {
  const { publicKey } = await ensureVapid();
  return { publicKey };
}

/** Rotates the VAPID key pair (PRODUCER only); old subscriptions stop working. */
export async function rotateVapid(user: SessionUser): Promise<{ publicKey: string }> {
  if (user.role !== 'PRODUCER') throw forbidden('Hanya PRODUCER boleh jana semula kunci push');
  const keys = webpush.generateVAPIDKeys();
  await setSetting(user, 'push.publicKey', keys.publicKey);
  await setSetting(user, 'push.privateKey', keys.privateKey);
  await prisma.pushSubscription.deleteMany({});
  await recordAudit({
    actor: user,
    action: 'PUSH_VAPID_ROTATED',
    entityType: 'AppSetting',
    entityId: 'push',
  });
  return { publicKey: keys.publicKey };
}

export async function saveSubscription(user: SessionUser, input: PushSubscriptionInput) {
  const endpoint = input.endpoint.trim();
  if (!/^https:\/\//i.test(endpoint)) throw notFound('Endpoint push tidak sah');
  if (!input.keys.p256dh || !input.keys.auth) throw notFound('Kunci langganan tidak lengkap');
  const row = await prisma.pushSubscription.upsert({
    where: { endpoint },
    update: {
      employeeId: user.employeeId,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      lastSeenAt: new Date(),
    },
    create: {
      employeeId: user.employeeId,
      endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      lastSeenAt: new Date(),
    },
  });
  return { id: row.id, endpoint: row.endpoint };
}

export async function removeSubscription(user: SessionUser, endpoint: string) {
  await prisma.pushSubscription.deleteMany({
    where: { endpoint, employeeId: user.employeeId },
  });
  return { removed: true };
}

export async function listMySubscriptions(user: SessionUser) {
  const rows = await prisma.pushSubscription.findMany({
    where: { employeeId: user.employeeId },
    select: { id: true, endpoint: true, createdAt: true, lastSeenAt: true },
    orderBy: { createdAt: 'desc' },
  });
  return {
    items: rows.map((row) => ({
      id: row.id,
      endpoint: row.endpoint,
      createdAt: row.createdAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
    })),
  };
}

/**
 * Sends a Web Push notification to every subscription of the given employees.
 * Subscriptions the push service rejects (410/404) are pruned.
 */
export async function sendPushToEmployees(
  employeeIds: string[],
  payload: { title: string; body: string; url?: string; tag?: string },
): Promise<number> {
  if (employeeIds.length === 0) return 0;
  const subscriptions = await prisma.pushSubscription.findMany({
    where: { employeeId: { in: employeeIds } },
  });
  if (subscriptions.length === 0) return 0;
  const vapid = await ensureVapid().catch(() => null);
  if (!vapid) return 0;
  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  const data = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: payload.url ?? '/',
    tag: payload.tag,
  });
  let sent = 0;
  await Promise.all(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          data,
          { TTL: 3600, urgency: 'normal' },
        );
        sent += 1;
        await prisma.pushSubscription
          .update({ where: { id: sub.id }, data: { lastSeenAt: new Date() } })
          .catch(() => null);
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => null);
        }
      }
    }),
  );
  return sent;
}

export async function sendPushTest(user: SessionUser) {
  const count = await sendPushToEmployees([user.employeeId], {
    title: 'MR Absorber HR',
    body: 'Ujian notifikasi push berjaya.',
    url: '/',
    tag: 'push-test',
  });
  return { ok: count > 0, sent: count };
}
