import * as webpush from 'web-push';
import type { SessionUser } from '../../auth/session.js';
import { prisma } from '../../db.js';
import { forbidden, notFound } from '../../errors.js';
import { readSetting, setSetting } from '../settings/service.js';
import { decryptField, encryptField } from '../../crypto/field.js';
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
export async function ensureVapid(): Promise<{
  publicKey: string;
  privateKey: string;
  subject: string;
}> {
  const rows = await prisma.appSetting.findMany({
    where: { key: { in: ['push.publicKey', 'push.privateKey'] } },
  });
  const map = new Map(rows.map((row) => [row.key, row.value]));
  let publicKey = map.get('push.publicKey') ?? null;
  let privateKey: string | null = null;
  const rawPrivate = map.get('push.privateKey');
  if (rawPrivate) {
    try {
      if (rawPrivate.startsWith('v1:')) {
        privateKey = decryptField(rawPrivate);
      } else {
        privateKey = rawPrivate;
        // Legacy plain value from the first deploy: encrypt it at rest now.
        await prisma.appSetting.update({
          where: { key: 'push.privateKey' },
          data: { value: encryptField(rawPrivate) },
        });
      }
    } catch {
      privateKey = null;
    }
  }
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
      update: { value: encryptField(privateKey) },
      create: { key: 'push.privateKey', value: encryptField(privateKey) },
    });
  }
  const subject = (await readSetting('push.subject')) ?? 'mailto:admin@mrabsorbermelaka.biz.id';
  return { publicKey, privateKey, subject };
}

/** Public key for the browser to subscribe with (any signed-in employee). */
export async function getPublicKey(): Promise<{ publicKey: string }> {
  const { publicKey } = await ensureVapid();
  return { publicKey };
}

/** Rotates the VAPID key pair (admin roles); old subscriptions stop working. */
export async function rotateVapid(user: SessionUser): Promise<{ publicKey: string }> {
  if (!['ADMIN_HR', 'OWNER', 'PRODUCER'].includes(user.role))
    throw forbidden('Only an admin, owner or producer can regenerate the push keys');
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
  if (!/^https:\/\//i.test(endpoint)) throw notFound('The push endpoint is not valid');
  if (!input.keys.p256dh || !input.keys.auth) throw notFound('The subscription keys are incomplete');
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
  try {
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  } catch (error) {
    console.warn('[push] invalid VAPID config', error instanceof Error ? error.message : error);
    return 0;
  }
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
          {
            TTL: 3600,
            // Alert urgency so iOS (APNs) shows the banner and plays the
            // notification sound instead of holding it as a background push.
            urgency: 'high',
          },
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
  try {
    const count = await sendPushToEmployees([user.employeeId], {
      title: 'MR Absorber HR',
      body: 'Test push notification succeeded.',
      url: '/',
      tag: 'push-test',
    });
    return { ok: count > 0, sent: count };
  } catch (error) {
    return {
      ok: false,
      sent: 0,
      error: error instanceof Error ? error.message : 'Push failed',
    };
  }
}
