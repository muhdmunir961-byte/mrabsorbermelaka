import { z } from 'zod';
import type { SessionUser } from '../../auth/session.js';
import { decryptField, encryptField } from '../../crypto/field.js';
import { env } from '../../env.js';
import { conflict, notFound, validationFailed } from '../../errors.js';
import { describeFace, matchEnrollment, type FaceDescribeResult } from '../../face/matcher.js';
import { faceRepository as repo } from './repository.js';
import { recordAudit } from '../audit/service.js';

/** A data URL carrying a JPEG or PNG, capped so a request cannot blow up memory. */
export const FaceImage = z
  .string()
  .max(4_000_000, 'Imej terlalu besar')
  .regex(/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/, 'Format imej tidak sah');

export const EnrollInput = z.object({ image: FaceImage }).strict();
export type EnrollInput = z.infer<typeof EnrollInput>;

export const VerifyInput = z.object({ image: FaceImage }).strict();
export type VerifyInput = z.infer<typeof VerifyInput>;

export const CheckInput = z.object({ image: FaceImage }).strict();
export type CheckInput = z.infer<typeof CheckInput>;

/** Strict oval rules: the whole face box must sit inside the oval guide. */
export const OVAL_RULES = {
  maxCenterOffsetX: 0.12,
  maxCenterOffsetY: 0.14,
  minSize: 0.24,
  maxSize: 0.82,
  /** Face box must stay inside these margins of the frame. */
  marginX: 0.08,
  marginY: 0.04,
} as const;

export interface OvalCheck {
  ok: boolean;
  message: string;
  centerOffsetX: number | null;
  centerOffsetY: number | null;
  sizeRatio: number | null;
}

/** Face present and the whole box comfortably inside the oval guide. */
export function checkOval(described: FaceDescribeResult): OvalCheck {
  if (!described.faceFound || !described.box) {
    return {
      ok: false,
      message: 'Tiada wajah dikesan. Pastikan wajah betul-betul dalam oval dan pencahayaan cukup.',
      centerOffsetX: null,
      centerOffsetY: null,
      sizeRatio: null,
    };
  }
  const offX = described.centerOffsetX ?? 1;
  const offY = described.centerOffsetY ?? 1;
  const size = described.sizeRatio ?? 0;
  const iw = described.imageWidth || 1;
  const ih = described.imageHeight || 1;
  const box = described.box;
  const left = box.x / iw;
  const right = (box.x + box.width) / iw;
  const top = box.y / ih;
  const bottom = (box.y + box.height) / ih;
  const inside =
    left >= OVAL_RULES.marginX &&
    right <= 1 - OVAL_RULES.marginX &&
    top >= OVAL_RULES.marginY &&
    bottom <= 1 - OVAL_RULES.marginY;
  if (size < OVAL_RULES.minSize) {
    return {
      ok: false,
      message: 'Wajah terlalu kecil. Dekatkan kamera dan letak wajah penuh dalam oval.',
      centerOffsetX: offX,
      centerOffsetY: offY,
      sizeRatio: size,
    };
  }
  if (size > OVAL_RULES.maxSize) {
    return {
      ok: false,
      message: 'Wajah terlalu dekat. Jauhkan kamera sikit dan letak wajah dalam oval.',
      centerOffsetX: offX,
      centerOffsetY: offY,
      sizeRatio: size,
    };
  }
  if (offX > OVAL_RULES.maxCenterOffsetX || offY > OVAL_RULES.maxCenterOffsetY || !inside) {
    return {
      ok: false,
      message: 'Wajah mesti betul-betul di dalam oval. Letak wajah di tengah dan cuba lagi.',
      centerOffsetX: offX,
      centerOffsetY: offY,
      sizeRatio: size,
    };
  }
  return {
    ok: true,
    message: 'Wajah berada di dalam oval.',
    centerOffsetX: offX,
    centerOffsetY: offY,
    sizeRatio: size,
  };
}

export interface EnrollmentStatus {
  enrolled: boolean;
  enrolledAt: string | null;
  threshold: number;
}

export async function status(user: SessionUser): Promise<EnrollmentStatus> {
  const row = await repo.find(user.employeeId);
  return {
    enrolled: row !== null,
    enrolledAt: row ? row.enrolledAt.toISOString() : null,
    threshold: env.FACE_MATCH_THRESHOLD,
  };
}

/**
 * Stores the reference photo and its descriptor, both encrypted. The descriptor
 * is what comparisons actually use; the photo exists so an admin can see whose
 * face is on file.
 */
export interface FaceCheckResult {
  faceFound: boolean;
  centered: boolean;
  message: string;
  centerOffsetX: number | null;
  centerOffsetY: number | null;
  sizeRatio: number | null;
}

/** Checks a capture before showing the preview / saving: face present and centred. */
export async function checkFace(_user: SessionUser, input: CheckInput): Promise<FaceCheckResult> {
  const described = await describeFace(input.image);
  if (!described.faceFound || !described.descriptor) {
    return {
      faceFound: false,
      centered: false,
      message: 'Tiada wajah dikesan. Pastikan wajah dalam oval dan pencahayaan cukup.',
      centerOffsetX: null,
      centerOffsetY: null,
      sizeRatio: null,
    };
  }
  const oval = checkOval(described);
  return {
    faceFound: true,
    centered: oval.ok,
    message: oval.message,
    centerOffsetX: oval.centerOffsetX,
    centerOffsetY: oval.centerOffsetY,
    sizeRatio: oval.sizeRatio,
  };
}

export async function enroll(user: SessionUser, input: EnrollInput): Promise<EnrollmentStatus> {
  const described = await describeFace(input.image);
  if (!described.faceFound || !described.descriptor) {
    throw validationFailed([
      {
        path: 'image',
        message: 'Tiada wajah dikesan. Ambil gambar semula dengan pencahayaan yang cukup.',
      },
    ]);
  }
  const oval = checkOval(described);
  if (!oval.ok) {
    throw validationFailed([{ path: 'image', message: oval.message }]);
  }

  // Store the encrypted 128-d face structure (descriptor) and the encrypted
  // reference photo. Verification only decrypts the descriptor; the raw photo
  // is never sent back to the browser.
  await repo.upsert(
    user.employeeId,
    encryptField(input.image),
    encryptField(
      JSON.stringify({
        version: 2,
        model: 'face-api-tiny-128',
        descriptor: described.descriptor,
      }),
    ),
  );

  await recordAudit({
    actor: user,
    action: 'FACE_ENROLLED',
    entityType: 'FaceEnrollment',
    entityId: user.employeeId,
  });

  return status(user);
}

export async function unenroll(user: SessionUser): Promise<{ enrolled: boolean }> {
  await repo.remove(user.employeeId);
  await recordAudit({
    actor: user,
    action: 'FACE_UNENROLLED',
    entityType: 'FaceEnrollment',
    entityId: user.employeeId,
  });
  return { enrolled: false };
}

export interface VerifyResult {
  matched: boolean;
  distance: number | null;
  threshold: number;
  message: string;
}

/**
 * Compares a live capture to the enrolled reference. The result is advisory for
 * attendance: it proves a face was presented, not that the person is who they
 * claim, so the clock-in flow still requires the employee's own session.
 */
export async function verify(user: SessionUser, input: VerifyInput): Promise<VerifyResult> {
  const row = await repo.find(user.employeeId);
  if (!row) {
    throw conflict('Wajah anda belum didaftarkan. Daftar wajah dahulu.');
  }

  const stored = decryptField(row.descriptorEnc);
  const result = await matchEnrollment(stored, input.image, env.FACE_MATCH_THRESHOLD);

  if (!result.faceFound) {
    return {
      matched: false,
      distance: null,
      threshold: result.threshold,
      message: 'Tiada wajah dikesan dalam gambar.',
    };
  }

  return {
    matched: result.match,
    distance: result.distance,
    threshold: result.threshold,
    message: result.match
      ? 'Wajah sepadan.'
      : `Wajah tidak sepadan (jarak ${result.distance}, had ${result.threshold}).`,
  };
}

export async function getReference(employeeId: string): Promise<string | null> {
  const row = await repo.find(employeeId);
  return row ? decryptField(row.referenceEnc) : null;
}

/**
 * Counter face check (no login): compares one capture against the descriptors of
 * today's active mechanics at a branch and returns the closest match inside the
 * configured threshold. Never exposes distances or descriptors to the client.
 */
export async function matchCounterFace(
  candidates: { employeeId: string }[],
  image: string,
): Promise<{ matched: boolean; employeeId: string | null; message: string }> {
  if (candidates.length === 0) {
    return { matched: false, employeeId: null, message: 'Tiada mekanik aktif berdaftar wajah' };
  }
  const described = await describeFace(image);
  if (!described.faceFound || !described.descriptor) {
    return { matched: false, employeeId: null, message: 'Tiada wajah dikesan dalam gambar.' };
  }
  let best: { employeeId: string; distance: number } | null = null;
  for (const candidate of candidates) {
    const row = await repo.find(candidate.employeeId);
    if (!row) continue;
    let descriptor: number[] | null = null;
    try {
      const parsed = JSON.parse(decryptField(row.descriptorEnc)) as { descriptor?: number[] };
      if (Array.isArray(parsed.descriptor) && parsed.descriptor.length === 128) {
        descriptor = parsed.descriptor;
      }
    } catch {
      descriptor = null;
    }
    if (!descriptor) continue;
    let sum = 0;
    for (let i = 0; i < 128; i += 1) {
      const diff = (described.descriptor[i] ?? 0) - (descriptor[i] ?? 0);
      sum += diff * diff;
    }
    const distance = Math.sqrt(sum);
    if (!best || distance < best.distance) best = { employeeId: candidate.employeeId, distance };
  }
  if (!best || best.distance > env.FACE_MATCH_THRESHOLD) {
    return {
      matched: false,
      employeeId: null,
      message: 'Wajah tidak sepadan dengan mekanik aktif.',
    };
  }
  return { matched: true, employeeId: best.employeeId, message: 'Wajah sepadan.' };
}

export { notFound };
