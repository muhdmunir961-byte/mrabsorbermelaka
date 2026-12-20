import type { SessionUser } from '../../auth/session.js';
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

export async function listSettings(user: SessionUser) {
  const rows = await prisma.appSetting.findMany();
  const out: Record<string, string> = {};
  for (const row of rows) {
    if (OWNER_ROLES.includes(user.role) || PUBLIC_KEYS.has(row.key)) {
      out[row.key] = row.value;
    }
  }
  return out;
}

export async function setSetting(user: SessionUser, key: string, value: string) {
  if (!MANAGER_ROLES.includes(user.role)) throw forbidden('Tiada akses tetapan');
  const row = await prisma.appSetting.upsert({
    where: { key },
    update: { value },
    create: { key, value },
  });
  await recordAudit({
    actor: user,
    action: 'SETTING_UPDATED',
    entityType: 'AppSetting',
    entityId: key,
    metadata: { key },
  });
  return { key: row.key, value: row.value, updatedAt: row.updatedAt.toISOString() };
}
