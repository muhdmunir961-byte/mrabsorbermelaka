import type { SessionUser } from '../../auth/session.js';
import { decryptField, encryptField } from '../../crypto/field.js';
import { prisma } from '../../db.js';
import { forbidden } from '../../errors.js';
import { recordAudit } from '../audit/service.js';
import { leaveEntitlementFor } from './leave-quota.js';
import { syncServiceCatalog } from './service-catalog.js';

const MANAGER_ROLES: readonly string[] = ['FOREMAN', 'ADMIN_HR', 'OWNER', 'PRODUCER'];
const OWNER_ROLES: readonly string[] = ['ADMIN_HR', 'OWNER', 'PRODUCER'];

/** Keys exposed to staff (non-sensitive policy flags). */
const PUBLIC_KEYS = new Set([
  'statutory.verifiedAt',
  'statutory.verifiedBy',
  'statutory.period',
  'company.name',
  'company.branchLabel',
]);

/** API keys, tokens and AI credentials: PRODUCER only, encrypted at rest. */
export function isSecretKey(key: string): boolean {
  if (/^ai\.configured$/i.test(key)) return false;
  if (/^push\.publicKey$/i.test(key)) return false;
  if (/^push\.privateKey$/i.test(key)) return true;
  return (
    /^ai\.apiKey$/i.test(key) ||
    /^ai\./i.test(key) ||
    /^telegram\./i.test(key) ||
    /^secret\./i.test(key) ||
    /(apikey|api_key|token|secret|password)$/i.test(key)
  );
}

/**
 * AI credentials and the AI provider stay PRODUCER-only. Every other setting
 * (company, stock, qr, telegram, push, integrations) is editable by the admin
 * roles ADMIN_HR / OWNER / PRODUCER.
 */
export function isAiOnlyKey(key: string): boolean {
  return /^ai\./i.test(key) || /^ai$/i.test(key);
}

function assertSecretAccess(user: SessionUser, key: string) {
  if (isAiOnlyKey(key) && user.role !== 'PRODUCER') {
    throw forbidden('Only a PRODUCER can manage the AI settings');
  }
  // Other secret/integration keys (telegram, payment, whatsapp, smtp, push) are
  // editable by the admin roles too, still encrypted at rest and masked on read.
  if (isSecretKey(key) && !OWNER_ROLES.includes(user.role)) {
    throw forbidden('Only an admin, owner or producer can manage API keys');
  }
}

function mask(value: string): string {
  if (value.length <= 4) return '••••';
  return '••••••••' + value.slice(-4);
}

export async function listSettings(user: SessionUser) {
  const rows = await prisma.appSetting.findMany();
  const out: Record<string, string> = {};
  for (const row of rows) {
    const secret = isSecretKey(row.key);
    if (secret) {
      // AI secrets stay PRODUCER-only; other secrets are masked for admins so
      // they can see a key is stored and replace it without reading it.
      if (isAiOnlyKey(row.key) && user.role !== 'PRODUCER') continue;
      if (user.role !== 'PRODUCER' && !OWNER_ROLES.includes(user.role)) continue;
      try {
        out[row.key] = mask(decryptField(row.value));
      } catch {
        out[row.key] = '••••';
      }
      continue;
    }
    if (row.key === 'ai.configured' && user.role !== 'PRODUCER') continue;
    if (
      OWNER_ROLES.includes(user.role) ||
      MANAGER_ROLES.includes(user.role) ||
      PUBLIC_KEYS.has(row.key) ||
      row.key.startsWith('stock.')
    ) {
      out[row.key] = row.value;
    }
  }
  return out;
}

export async function setSetting(user: SessionUser, key: string, value: string) {
  assertSecretAccess(user, key);
  if (!OWNER_ROLES.includes(user.role) && !MANAGER_ROLES.includes(user.role)) {
    throw forbidden('No access to settings');
  }
  const stored = isSecretKey(key) ? encryptField(value) : value;
  const row = await prisma.appSetting.upsert({
    where: { key },
    update: { value: stored },
    create: { key, value: stored },
  });
  let applied: Record<string, unknown> | undefined;
  if (key === 'company.annualLeave') {
    // Quota is the single source of truth: every employee and this year's
    // balance follow it the moment admin changes the number.
    const days = Math.max(0, Math.min(120, Math.round(Number(value))));
    if (Number.isFinite(days)) {
      applied = await leaveEntitlementFor(days);
    }
  }
  if (key === 'stock.services') {
    // The job form and the stock form share one service catalogue, so the list
    // admin saves here is what jobs and stock items can pick from.
    applied = await syncServiceCatalog(value);
  }
  if (key === 'stock.positions' || key === 'stock.suppliers') {
    applied = { total: value.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean).length };
  }
  if (isSecretKey(key) && key.toLowerCase() === 'ai.apikey') {
    await prisma.appSetting.upsert({
      where: { key: 'ai.configured' },
      update: { value: 'true' },
      create: { key: 'ai.configured', value: 'true' },
    });
  }
  await recordAudit({
    actor: user,
    action: 'SETTING_UPDATED',
    entityType: 'AppSetting',
    entityId: key,
    metadata: { key, secret: isSecretKey(key) },
  });
  return {
    key: row.key,
    value: isSecretKey(key) ? mask(value) : row.value,
    updatedAt: row.updatedAt.toISOString(),
    ...(applied ? { applied } : {}),
  };
}

export async function deleteSetting(user: SessionUser, key: string) {
  assertSecretAccess(user, key);
  if (!OWNER_ROLES.includes(user.role)) throw forbidden('No access to settings');
  await prisma.appSetting.deleteMany({ where: { key } });
  if (key.toLowerCase() === 'ai.apikey') {
    await prisma.appSetting.deleteMany({ where: { key: 'ai.configured' } });
  }
  await recordAudit({
    actor: user,
    action: 'SETTING_DELETED',
    entityType: 'AppSetting',
    entityId: key,
    metadata: { key },
  });
  return { deleted: true };
}

/** Internal: read a setting, decrypting secret values. Never expose directly. */
export async function readSetting(key: string): Promise<string | null> {
  const row = await prisma.appSetting.findUnique({ where: { key } });
  if (!row) return null;
  if (isSecretKey(key)) {
    try {
      return decryptField(row.value);
    } catch {
      return null;
    }
  }
  return row.value;
}
