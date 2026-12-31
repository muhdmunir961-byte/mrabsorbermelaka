import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { SessionUser } from '../../auth/session.js';
import { prisma } from '../../db.js';
import { env } from '../../env.js';
import { conflict, notFound, unauthenticated } from '../../errors.js';
import { recordAudit } from '../audit/service.js';

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const RP_NAME = 'MR Absorber HR';

export function relyingParty() {
  const base = env.APP_BASE_URL ? new URL(env.APP_BASE_URL) : null;
  const rpID = env.WEBAUTHN_RP_ID ?? base?.hostname ?? 'localhost';
  const origins = new Set<string>();
  if (env.WEBAUTHN_ORIGIN) {
    for (const origin of env.WEBAUTHN_ORIGIN.split(',')) {
      const trimmed = origin.trim();
      if (trimmed) origins.add(trimmed);
    }
  }
  if (base) origins.add(base.origin);
  for (const origin of env.CORS_ORIGIN.split(',')) {
    const trimmed = origin.trim();
    if (trimmed) origins.add(trimmed);
  }
  if (origins.size === 0) origins.add('http://localhost:5173');
  return { rpID, origins: [...origins] };
}

function parseTransports(value: string | null): string[] | undefined {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string')
      : undefined;
  } catch {
    return undefined;
  }
}

export async function listPasskeys(user: SessionUser) {
  const rows = await prisma.passkeyCredential.findMany({
    where: { employeeId: user.employeeId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      credentialId: true,
      deviceName: true,
      transports: true,
      createdAt: true,
      lastUsedAt: true,
    },
  });
  return rows.map((row) => ({
    id: row.id,
    deviceName: row.deviceName ?? 'Face ID / fingerprint device',
    transports: parseTransports(row.transports) ?? [],
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
  }));
}

export async function beginRegistration(user: SessionUser) {
  const employee = await prisma.employee.findUnique({
    where: { id: user.employeeId },
    select: { id: true, fullName: true, email: true, phone: true },
  });
  if (!employee) throw notFound('Account not found');
  const existing = await prisma.passkeyCredential.findMany({
    where: { employeeId: user.employeeId },
    select: { credentialId: true, transports: true },
  });
  const { rpID } = relyingParty();
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userName: employee.email ?? employee.phone,
    userDisplayName: employee.fullName,
    userID: new TextEncoder().encode(employee.id),
    attestationType: 'none',
    timeout: 180_000,
    // Do not pin authenticatorAttachment: on Android, "platform" combined with
    // residentKey "required" can time out with NotAllowedError when Chrome
    // routes the passkey through Google Password Manager / screen lock.
    authenticatorSelection: {
      // Discoverable (resident) credential is required for the passwordless
      // "Buka dengan Face ID" button, which does not know the user's ID yet.
      residentKey: 'required',
      userVerification: 'required',
    },
    excludeCredentials: existing.map((cred) => ({
      id: cred.credentialId,
      ...(parseTransports(cred.transports) ? { transports: parseTransports(cred.transports) } : {}),
    })),
  });
  await prisma.passkeyChallenge.deleteMany({
    where: { employeeId: user.employeeId, purpose: 'REGISTER' },
  });
  await prisma.passkeyChallenge.create({
    data: {
      challenge: options.challenge,
      employeeId: user.employeeId,
      purpose: 'REGISTER',
      expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
    },
  });
  return options;
}

export async function verifyRegistration(
  user: SessionUser,
  rawResponse: unknown,
  deviceName?: string,
) {
  const response = rawResponse as RegistrationResponseJSON;
  const challenge = await prisma.passkeyChallenge.findFirst({
    where: { employeeId: user.employeeId, purpose: 'REGISTER', expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  if (!challenge) throw unauthenticated('The registration challenge has expired. Try again.');
  const { rpID, origins } = relyingParty();
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: origins,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
  } catch {
    throw unauthenticated('Face ID registration could not be verified');
  }
  await prisma.passkeyChallenge.delete({ where: { id: challenge.id } }).catch(() => null);
  if (!verification.verified || !verification.registrationInfo) {
    throw unauthenticated('Face ID registration is not valid');
  }
  const info = verification.registrationInfo;
  const credentialId = info.credential.id;
  const existing = await prisma.passkeyCredential.findUnique({ where: { credentialId } });
  if (existing && existing.employeeId !== user.employeeId) {
    throw conflict('This device is already registered to another account');
  }
  const publicKey = Buffer.from(info.credential.publicKey).toString('base64url');
  await prisma.passkeyCredential.upsert({
    where: { credentialId },
    update: {
      publicKey,
      counter: info.credential.counter,
      deviceName: deviceName ?? existing?.deviceName ?? 'Face ID / fingerprint device',
      transports: JSON.stringify(info.credential.transports ?? []),
    },
    create: {
      employeeId: user.employeeId,
      credentialId,
      publicKey,
      counter: info.credential.counter,
      deviceName: deviceName ?? 'Face ID / fingerprint device',
      transports: JSON.stringify(info.credential.transports ?? []),
    },
  });
  await recordAudit({
    actor: user,
    action: 'PASSKEY_REGISTERED',
    entityType: 'PasskeyCredential',
    entityId: credentialId,
    metadata: { deviceName: deviceName ?? null },
  });
  return { enrolled: true, deviceName: deviceName ?? 'Face ID / fingerprint device' };
}

export async function removePasskey(user: SessionUser, passkeyId: string) {
  const row = await prisma.passkeyCredential.findUnique({ where: { id: passkeyId } });
  if (!row || row.employeeId !== user.employeeId) throw notFound('Device not found');
  await prisma.passkeyCredential.delete({ where: { id: passkeyId } });
  await recordAudit({
    actor: user,
    action: 'PASSKEY_REMOVED',
    entityType: 'PasskeyCredential',
    entityId: passkeyId,
  });
  return { removed: true };
}

export async function beginLogin(credentialId?: string) {
  const { rpID } = relyingParty();
  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: 'required',
    timeout: 180_000,
    ...(credentialId ? { allowCredentials: [{ id: credentialId }] } : {}),
  });
  await prisma.passkeyChallenge.create({
    data: {
      challenge: options.challenge,
      purpose: 'LOGIN',
      expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
    },
  });
  return options;
}

export async function beginUnlock(user: SessionUser) {
  const { rpID } = relyingParty();
  const creds = await prisma.passkeyCredential.findMany({
    where: { employeeId: user.employeeId },
    select: { credentialId: true, transports: true },
  });
  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: 'required',
    timeout: 180_000,
    allowCredentials: creds.length
      ? creds.map((c) => ({
          id: c.credentialId,
          ...(parseTransports(c.transports) ? { transports: parseTransports(c.transports) } : {}),
        }))
      : undefined,
  });
  await prisma.passkeyChallenge.deleteMany({
    where: { employeeId: user.employeeId, purpose: 'UNLOCK' },
  });
  await prisma.passkeyChallenge.create({
    data: {
      challenge: options.challenge,
      employeeId: user.employeeId,
      purpose: 'UNLOCK',
      expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
    },
  });
  return options;
}

function challengeFromClientData(clientDataJSON: string): string | null {
  try {
    const parsed = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8')) as {
      challenge?: unknown;
    };
    return typeof parsed.challenge === 'string' ? parsed.challenge : null;
  } catch {
    return null;
  }
}

async function verifyAssertion(
  rawResponse: unknown,
  purpose: 'LOGIN' | 'UNLOCK',
  expectedEmployeeId?: string,
) {
  const response = rawResponse as AuthenticationResponseJSON;
  if (!response || typeof response.id !== 'string' || !response.response?.clientDataJSON) {
    throw unauthenticated('The Face ID response is not valid');
  }
  const challengeValue = challengeFromClientData(response.response.clientDataJSON);
  if (!challengeValue) throw unauthenticated('The Face ID challenge is not valid');
  const challenge = await prisma.passkeyChallenge.findUnique({
    where: { challenge: challengeValue },
  });
  if (!challenge || challenge.purpose !== purpose || challenge.expiresAt.getTime() <= Date.now()) {
    throw unauthenticated('The Face ID challenge has expired. Try again.');
  }
  if (expectedEmployeeId && challenge.employeeId !== expectedEmployeeId) {
    throw unauthenticated('This Face ID challenge is not for this account');
  }
  const credential = await prisma.passkeyCredential.findUnique({
    where: { credentialId: response.id },
  });
  if (!credential) throw unauthenticated('This device is not registered yet');
  if (expectedEmployeeId && credential.employeeId !== expectedEmployeeId) {
    throw unauthenticated('This device does not belong to the signed-in account');
  }

  const { rpID, origins } = relyingParty();
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: origins,
      expectedRPID: rpID,
      credential: {
        id: credential.credentialId,
        publicKey: new Uint8Array(Buffer.from(credential.publicKey, 'base64url')),
        counter: credential.counter,
        ...(parseTransports(credential.transports)
          ? { transports: parseTransports(credential.transports) }
          : {}),
      },
      requireUserVerification: true,
    });
  } catch {
    throw unauthenticated('Face ID verification failed');
  }
  if (!verification.verified) throw unauthenticated('Face ID verification is not valid');

  await prisma.passkeyCredential.update({
    where: { id: credential.id },
    data: { counter: verification.authenticationInfo.newCounter, lastUsedAt: new Date() },
  });
  await prisma.passkeyChallenge.delete({ where: { id: challenge.id } }).catch(() => null);
  return credential;
}

export async function verifyLogin(rawResponse: unknown) {
  const credential = await verifyAssertion(rawResponse, 'LOGIN');
  const employee = await prisma.employee.findUnique({
    where: { id: credential.employeeId },
    select: { id: true, fullName: true, role: true, status: true },
  });
  if (!employee || employee.status !== 'ACTIVE') {
    throw unauthenticated('This employee account is not active');
  }
  await recordAudit({
    actor: { employeeId: employee.id, fullName: employee.fullName },
    action: 'LOGIN',
    entityType: 'Employee',
    entityId: employee.id,
    metadata: { provider: 'passkey' },
  });
  return { employeeId: employee.id, fullName: employee.fullName, role: employee.role };
}

/**
 * Verifies a WebAuthn assertion for attendance clock-in using the device's
 * built-in Face ID / fingerprint. Reuses the UNLOCK challenge purpose and
 * requires the credential to belong to the signed-in employee.
 */
export async function verifyBiometricForClockIn(
  user: SessionUser,
  rawResponse: unknown,
): Promise<{ credentialId: string }> {
  const credential = await verifyAssertion(rawResponse, 'UNLOCK', user.employeeId);
  return { credentialId: credential.id };
}

export async function verifyUnlock(user: SessionUser, rawResponse: unknown) {
  const credential = await verifyAssertion(rawResponse, 'UNLOCK', user.employeeId);
  await recordAudit({
    actor: user,
    action: 'PASSKEY_UNLOCK',
    entityType: 'PasskeyCredential',
    entityId: credential.id,
  });
  return { unlocked: true };
}
