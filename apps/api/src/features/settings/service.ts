import type { SessionUser } from '../../auth/session.js';
import { decryptField, encryptField } from '../../crypto/field.js';
import { prisma } from '../../db.js';
import { forbidden } from '../../errors.js';
import { recordAudit } from '../audit/service.js';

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

/** Only PRODUCER may read or write secret/AI settings. */
function assertSecretAccess(user: SessionUser, key: string) {
  if (isSecretKey(key) && user.role !== 'PRODUCER') {
    throw forbidden('Only a PRODUCER can manage API keys / AI settings');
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
      if (user.role !== 'PRODUCER') continue;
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
  if (!isSecretKey(key) && !MANAGER_ROLES.includes(user.role)) {
    throw forbidden('No access to settings');
  }
  const stored = isSecretKey(key) ? encryptField(value) : value;
  const row = await prisma.appSetting.upsert({
    where: { key },
    update: { value: stored },
    create: { key, value: stored },
  });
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
  };
}

export async function deleteSetting(user: SessionUser, key: string) {
  assertSecretAccess(user, key);
  if (!MANAGER_ROLES.includes(user.role)) throw forbidden('No access to settings');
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
