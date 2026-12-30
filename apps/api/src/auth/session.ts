import { createHmac, createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Role } from '@mr/shared';
import { env } from '../env.js';
import { prisma } from '../db.js';

export const SESSION_COOKIE = 'mr_session';
/** Absolute lifetime of a session (30 days), so an installed PWA stays signed in. */
const MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
/** A session unused for this long is revoked, even before its absolute expiry. */
const IDLE_TIMEOUT_SECONDS = 60 * 60 * 24 * 7;
/** lastSeenAt is written at most this often, to keep Turso writes low. */
const LAST_SEEN_WRITE_INTERVAL_MS = 5 * 60 * 1000;

export interface SessionUser {
  sessionId: string;
  employeeId: string;
  role: Role;
  fullName: string;
  /** Unix seconds. */
  expiresAt: number;
  /** Filled on each request from the employee row, not part of the signed token. */
  branchId?: string;
  branchCode?: string;
  avatarUrl?: string | null;
}

const b64url = (input: Buffer | string): string => Buffer.from(input).toString('base64url');

function sign(payload: string): string {
  return createHmac('sha256', env.SESSION_SECRET).update(payload).digest('base64url');
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function signPayload(payload: SessionUser): string {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${sign(body)}`;
}

/** Pure signature/expiry decode. Does NOT check server-side revocation. */
export function decodeSession(token: string | undefined): SessionUser | null {
  if (!token) return null;
  const separator = token.lastIndexOf('.');
  if (separator <= 0) return null;

  const body = token.slice(0, separator);
  const provided = token.slice(separator + 1);
  const expected = sign(body);

  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const parsed: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null) return null;
    const candidate = parsed as Partial<SessionUser>;
    if (
      typeof candidate.sessionId !== 'string' ||
      typeof candidate.employeeId !== 'string' ||
      typeof candidate.role !== 'string' ||
      typeof candidate.fullName !== 'string' ||
      typeof candidate.expiresAt !== 'number'
    ) {
      return null;
    }
    if (candidate.expiresAt * 1000 <= Date.now()) return null;
    return candidate as SessionUser;
  } catch {
    return null;
  }
}

export interface SessionMeta {
  ip?: string;
  userAgent?: string;
}

/**
 * Creates a fresh server-side session. Every login/rotation gets a new id, so a
 * stolen old cookie cannot be replayed after logout or rotation.
 */
export async function createSession(
  user: Omit<SessionUser, 'expiresAt' | 'sessionId'>,
  meta: SessionMeta = {},
): Promise<string> {
  const sessionId = randomUUID();
  const expiresAt = Math.floor(Date.now() / 1000) + MAX_AGE_SECONDS;
  const payload: SessionUser = {
    sessionId,
    employeeId: user.employeeId,
    role: user.role,
    fullName: user.fullName,
    expiresAt,
  };
  const token = signPayload(payload);
  const ipHash = meta.ip ? createHash('sha256').update(meta.ip).digest('hex').slice(0, 32) : null;
  await prisma.session.create({
    data: {
      id: sessionId,
      employeeId: user.employeeId,
      tokenHash: hashToken(token),
      expiresAt: new Date(expiresAt * 1000),
      lastSeenAt: new Date(),
      ipHash,
      userAgent: meta.userAgent ? meta.userAgent.slice(0, 300) : null,
    },
  });
  return token;
}

/**
 * Verifies a token against the Session table: signature, absolute expiry, idle
 * timeout, revocation, and token-hash match. Returns null for any failure.
 */
export async function verifySessionToken(token: string | undefined): Promise<SessionUser | null> {
  const decoded = decodeSession(token);
  if (!decoded || !token) return null;

  const row = await prisma.session.findUnique({ where: { id: decoded.sessionId } });
  if (!row) return null;
  if (row.revokedAt !== null) return null;
  if (row.employeeId !== decoded.employeeId) return null;
  if (row.expiresAt.getTime() <= Date.now()) return null;

  const expectedHash = Buffer.from(row.tokenHash);
  const actualHash = Buffer.from(hashToken(token));
  if (
    expectedHash.length !== actualHash.length ||
    !timingSafeEqual(expectedHash, actualHash)
  ) {
    return null;
  }

  const idleDeadline = row.lastSeenAt.getTime() + IDLE_TIMEOUT_SECONDS * 1000;
  if (idleDeadline <= Date.now()) {
    await prisma.session
      .update({ where: { id: row.id }, data: { revokedAt: new Date() } })
      .catch(() => null);
    return null;
  }

  if (Date.now() - row.lastSeenAt.getTime() > LAST_SEEN_WRITE_INTERVAL_MS) {
    await prisma.session
      .update({ where: { id: row.id }, data: { lastSeenAt: new Date() } })
      .catch(() => null);
  }

  return decoded;
}

/** Revokes the current session on logout. */
export async function revokeSession(sessionId: string): Promise<void> {
  await prisma.session
    .updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date() } })
    .catch(() => null);
}

/** Revokes every active session for an employee, optionally keeping one. */
export async function revokeAllSessions(
  employeeId: string,
  exceptSessionId?: string,
): Promise<number> {
  const result = await prisma.session.updateMany({
    where: {
      employeeId,
      revokedAt: null,
      ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
    },
    data: { revokedAt: new Date() },
  });
  return result.count;
}

/** Housekeeping: delete expired sessions older than 30 days. */
export async function purgeExpiredSessions(): Promise<void> {
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  await prisma.session.deleteMany({ where: { expiresAt: { lt: cutoff } } }).catch(() => null);
}

export const sessionCookieOptions = {
  httpOnly: true,
  ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  sameSite: 'lax' as const,
  secure: env.NODE_ENV === 'production',
  path: '/',
  // Persistent so an installed PWA is not signed out every time Android closes
  // it. Server-side absolute and idle expiry still cap the session.
  maxAge: MAX_AGE_SECONDS,
};

/** Options for clearing the cookie: domain/path/secure must match the original. */
export const clearSessionCookieOptions = {
  httpOnly: true,
  ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  sameSite: 'lax' as const,
  secure: env.NODE_ENV === 'production',
  path: '/',
};
