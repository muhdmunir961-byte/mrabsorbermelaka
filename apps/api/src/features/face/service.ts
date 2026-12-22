import { z } from 'zod';
import type { SessionUser } from '../../auth/session.js';
import { decryptField, encryptField } from '../../crypto/field.js';
import { env } from '../../env.js';
import { conflict, notFound, validationFailed } from '../../errors.js';
import { describeFace, matchEnrollment } from '../../face/matcher.js';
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

/** How far the face centre may drift from the middle of the oval. */
const MAX_CENTER_OFFSET = 0.18;
/** Minimum face height relative to the frame. */
const MIN_FACE_SIZE = 0.16;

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
  const offX = described.centerOffsetX ?? 1;
  const offY = described.centerOffsetY ?? 1;
  const size = described.sizeRatio ?? 0;
  const centered = offX <= MAX_CENTER_OFFSET && offY <= MAX_CENTER_OFFSET && size >= MIN_FACE_SIZE;
  return {
    faceFound: true,
    centered,
    message: centered
      ? 'Wajah dikesan di tengah oval.'
      : size < MIN_FACE_SIZE
        ? 'Wajah terlalu kecil. Dekatkan sedikit ke kamera dan letak wajah di tengah oval.'
        : 'Wajah tidak di tengah. Letakkan wajah betul-betul dalam oval dan cuba lagi.',
    centerOffsetX: offX,
    centerOffsetY: offY,
    sizeRatio: size,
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
  const offX = described.centerOffsetX ?? 1;
  const offY = described.centerOffsetY ?? 1;
  const size = described.sizeRatio ?? 0;
  if (offX > MAX_CENTER_OFFSET || offY > MAX_CENTER_OFFSET || size < MIN_FACE_SIZE) {
    throw validationFailed([
      {
        path: 'image',
        message:
          size < MIN_FACE_SIZE
            ? 'Wajah terlalu kecil. Dekatkan ke kamera dan letak wajah di tengah oval.'
            : 'Wajah tidak di tengah. Letakkan wajah betul-betul dalam oval dan cuba lagi.',
      },
    ]);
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

export { notFound };
