import { randomBytes } from 'node:crypto';
import { Role } from '@mr/shared';
import { prisma } from '../../db.js';
import { conflict, forbidden, notFound, validationFailed } from '../../errors.js';
import type { SessionUser } from '../../auth/session.js';
import { recordAudit } from '../audit/service.js';
import { ADMIN_ROLES } from '../../auth/guard.js';

/** Roles a link may offer. OWNER is never self-service — only a PRODUCER can hand it out. */
const LINK_ROLES = ['STAFF', 'FOREMAN', 'ADMIN_HR'] as const;
export type LinkRole = (typeof LINK_ROLES)[number];

export interface InviteLinkView {
  id: string;
  token: string;
  url: string;
  label: string | null;
  roleChoices: LinkRole[];
  branchCode: string;
  maxUses: number;
  usedCount: number;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  state: 'ACTIVE' | 'USED' | 'REVOKED' | 'EXPIRED';
}

function baseUrl(): string {
  const raw = process.env.APP_BASE_URL ?? 'https://mrabsorbermelaka.biz.id';
  return raw.replace(/\/+$/, '');
}

function stateOf(row: {
  usedCount: number;
  maxUses: number;
  revokedAt: Date | null;
  expiresAt: Date;
}): InviteLinkView['state'] {
  if (row.revokedAt) return 'REVOKED';
  if (row.usedCount >= row.maxUses) return 'USED';
  if (row.expiresAt.getTime() <= Date.now()) return 'EXPIRED';
  return 'ACTIVE';
}

function toView(row: {
  id: string;
  token: string;
  label: string | null;
  roleChoices: string;
  branchCode: string;
  maxUses: number;
  usedCount: number;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}): InviteLinkView {
  return {
    id: row.id,
    token: row.token,
    url: `${baseUrl()}/join/${row.token}`,
    label: row.label,
    roleChoices: row.roleChoices
      .split(',')
      .map((r) => r.trim())
      .filter((r): r is LinkRole => (LINK_ROLES as readonly string[]).includes(r)),
    branchCode: row.branchCode,
    maxUses: row.maxUses,
    usedCount: row.usedCount,
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    state: stateOf(row),
  };
}

export async function listInviteLinks(user: SessionUser): Promise<InviteLinkView[]> {
  if (!ADMIN_ROLES.includes(user.role)) throw forbidden();
  const rows = await prisma.inviteLink.findMany({
    orderBy: { createdAt: 'desc' },
    take: 60,
  });
  return rows.map(toView);
}

export async function createInviteLink(
  user: SessionUser,
  input: { label?: string; roleChoices?: string[]; branchCode?: string; maxUses?: number; days?: number },
): Promise<InviteLinkView> {
  if (!ADMIN_ROLES.includes(user.role)) throw forbidden();
  const choices = (input.roleChoices?.length ? input.roleChoices : ['STAFF', 'FOREMAN'])
    .map((r) => r.toUpperCase())
    .filter((r): r is LinkRole => (LINK_ROLES as readonly string[]).includes(r));
  if (choices.length === 0) {
    throw validationFailed([{ path: 'roleChoices', message: 'Pick at least one role' }]);
  }
  const branchCode = (input.branchCode ?? 'MELAKA_UTAMA').toUpperCase();
  const branch = await prisma.branch.findUnique({ where: { code: branchCode } });
  if (!branch) throw notFound(`Cawangan ${branchCode} tidak wujud`);
  const days = Math.min(60, Math.max(1, Math.round(input.days ?? 7)));
  const maxUses = Math.min(50, Math.max(1, Math.round(input.maxUses ?? 1)));
  const row = await prisma.inviteLink.create({
    data: {
      token: `MRJ-${randomBytes(9).toString('base64url').toUpperCase()}`,
      label: input.label?.trim().slice(0, 80) || null,
      roleChoices: choices.join(','),
      branchCode,
      maxUses,
      expiresAt: new Date(Date.now() + days * 24 * 3600 * 1000),
      createdById: user.employeeId,
    },
  });
  await recordAudit({
    actor: user,
    action: 'INVITE_LINK_CREATED',
    entityType: 'InviteLink',
    entityId: row.id,
    metadata: { roles: choices, branchCode, maxUses, days },
  });
  return toView(row);
}

export async function revokeInviteLink(user: SessionUser, id: string): Promise<{ id: string }> {
  if (!ADMIN_ROLES.includes(user.role)) throw forbidden();
  const row = await prisma.inviteLink.findUnique({ where: { id } });
  if (!row) throw notFound('Pautan jemputan tidak dijumpai');
  await prisma.inviteLink.update({ where: { id }, data: { revokedAt: new Date() } });
  await recordAudit({
    actor: user,
    action: 'INVITE_LINK_REVOKED',
    entityType: 'InviteLink',
    entityId: id,
  });
  return { id };
}

export interface PublicInviteView {
  valid: boolean;
  message: string;
  label: string | null;
  roleChoices: LinkRole[];
  branchCode: string;
  expiresAt: string | null;
  remaining: number;
}

/** Public (no session): the join page reads what the link allows before Google sign-in. */
export async function getPublicInvite(token: string): Promise<PublicInviteView> {
  const row = await prisma.inviteLink.findUnique({ where: { token: token.trim() } });
  if (!row) {
    return {
      valid: false,
      message: 'This invite link does not exist.',
      label: null,
      roleChoices: [],
      branchCode: 'MELAKA_UTAMA',
      expiresAt: null,
      remaining: 0,
    };
  }
  const state = stateOf(row);
  const remaining = Math.max(0, row.maxUses - row.usedCount);
  const view = toView(row);
  return {
    valid: state === 'ACTIVE',
    message:
      state === 'ACTIVE'
        ? 'Invite link is valid.'
        : state === 'USED'
          ? 'This invite link has already been used.'
          : state === 'REVOKED'
            ? 'This invite link was revoked.'
            : 'This invite link has expired.',
    label: row.label,
    roleChoices: view.roleChoices,
    branchCode: row.branchCode,
    expiresAt: row.expiresAt.toISOString(),
    remaining,
  };
}

/**
 * Looks up an active invite by token. Used by the Google callback to decide
 * whether a brand-new Google account may create its own employee row.
 */
export async function findActiveInvite(token: string) {
  const row = await prisma.inviteLink.findUnique({ where: { token: token.trim() } });
  if (!row) return null;
  if (stateOf(row) !== 'ACTIVE') return null;
  return row;
}

/** Consumes one use of the link. Returns false when someone else took the last one. */
export async function consumeInvite(id: string): Promise<boolean> {
  const row = await prisma.inviteLink.findUnique({ where: { id } });
  if (!row) return false;
  if (stateOf(row) !== 'ACTIVE') return false;
  await prisma.inviteLink.update({ where: { id }, data: { usedCount: { increment: 1 } } });
  return true;
}

export function parseLinkRoles(raw: string): LinkRole[] {
  return raw
    .split(',')
    .map((r) => r.trim())
    .filter((r): r is LinkRole => (LINK_ROLES as readonly string[]).includes(r));
}

export function assertRoleOffered(offered: LinkRole[], role: string): LinkRole {
  const parsed = Role.safeParse(role);
  if (!parsed.success || !(LINK_ROLES as readonly string[]).includes(parsed.data)) {
    throw validationFailed([{ path: 'role', message: 'That role cannot be self-selected' }]);
  }
  if (!offered.includes(parsed.data as LinkRole)) {
    throw conflict('This invite link does not offer that role');
  }
  return parsed.data as LinkRole;
}
