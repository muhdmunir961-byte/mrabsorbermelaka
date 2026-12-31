import { z } from 'zod';
import type { SessionUser } from '../../auth/session.js';
import { decryptField, encryptField } from '../../crypto/field.js';
import { env } from '../../env.js';
import { conflict, notFound, validationFailed } from '../../errors.js';
import {
  describeFace,
  detectFaceBox,
  matchEnrollment,
  type FaceDescribeResult,
} from '../../face/matcher.js';
import { faceRepository as repo } from './repository.js';
import { recordAudit } from '../audit/service.js';
import { analyseEnrollFace } from '../ai/service.js';

/** A data URL carrying a JPEG or PNG, capped so a request cannot blow up memory. */
export const FaceImage = z
  .string()
  .max(4_000_000, 'The image is too large')
  .regex(/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/, 'Invalid image format');

export const EnrollInput = z.object({ image: FaceImage }).strict();
export type EnrollInput = z.infer<typeof EnrollInput>;

export const VerifyInput = z.object({ image: FaceImage }).strict();
export type VerifyInput = z.infer<typeof VerifyInput>;

export const CheckInput = z.object({ image: FaceImage }).strict();
export type CheckInput = z.infer<typeof CheckInput>;

/**
 * Oval rules. Phones hold the camera close, so a selfie normally fills most of
 * the frame: the upper size bound is only a sanity cap, and a big face is
 * accepted without the frame-margin test (the box is allowed to touch the
 * edges). Only a face that is clearly too small or badly off-centre is refused.
 */
export const OVAL_RULES = {
  maxCenterOffsetX: 0.22,
  maxCenterOffsetY: 0.24,
  minSize: 0.16,
  maxSize: 1.10,
  /** Face box must stay inside these margins of the frame when it is small. */
  marginX: 0.02,
  marginY: 0.01,
  /** From this size up the face is a close selfie and may touch the edges. */
  bigFace: 0.55,
} as const;

export interface OvalCheck {
  ok: boolean;
  message: string;
  /** What the person has to do next, so the live camera can coach them. */
  direction: FaceDirection;
  /** Two or three words for the big on-camera prompt. */
  hint: string;
  centerOffsetX: number | null;
  centerOffsetY: number | null;
  /** Signed offset of the face centre (-0.5 .. 0.5) for drawing the overlay. */
  offsetX: number | null;
  offsetY: number | null;
  sizeRatio: number | null;
}

export type FaceDirection =
  | 'NO_FACE'
  | 'MOVE_CLOSER'
  | 'MOVE_BACK'
  | 'MOVE_LEFT'
  | 'MOVE_RIGHT'
  | 'MOVE_UP'
  | 'MOVE_DOWN'
  | 'HOLD_STILL';

/**
 * The camera feed is mirrored (selfie view), so a face that sits to the left in
 * the picture is on the person's left. The capture is not mirrored, so the
 * offset signs below are the raw image coordinates and the client flips the
 * arrow, never the words.
 */
export function checkOval(described: FaceDescribeResult): OvalCheck {
  if (!described.faceFound || !described.box) {
    return {
      ok: false,
      message: 'No face detected. Put your head inside the circle.',
      direction: 'NO_FACE',
      hint: 'Put your head inside the circle',
      centerOffsetX: null,
      centerOffsetY: null,
      offsetX: null,
      offsetY: null,
      sizeRatio: null,
    };
  }
  const offX = described.centerOffsetX ?? 1;
  const offY = described.centerOffsetY ?? 1;
  const signedX = described.offsetX ?? 0;
  const signedY = described.offsetY ?? 0;
  const size = described.sizeRatio ?? 0;
  const iw = described.imageWidth || 1;
  const ih = described.imageHeight || 1;
  const box = described.box;
  const left = box.x / iw;
  const right = (box.x + box.width) / iw;
  const top = box.y / ih;
  const bottom = (box.y + box.height) / ih;
  const inside =
    size >= OVAL_RULES.bigFace ||
    (left >= OVAL_RULES.marginX &&
      right <= 1 - OVAL_RULES.marginX &&
      top >= OVAL_RULES.marginY &&
      bottom <= 1 - OVAL_RULES.marginY);
  const base = { centerOffsetX: offX, centerOffsetY: offY, offsetX: signedX, offsetY: signedY, sizeRatio: size };
  if (size < OVAL_RULES.minSize) {
    return {
      ok: false,
      message: 'Face is too small. Move closer and fill the circle.',
      direction: 'MOVE_CLOSER',
      hint: 'Move closer',
      ...base,
    };
  }
  if (size > OVAL_RULES.maxSize) {
    return {
      ok: false,
      message: 'Face is too close. Hold the phone a little further away.',
      direction: 'MOVE_BACK',
      hint: 'Move back a little',
      ...base,
    };
  }
  if (offX > OVAL_RULES.maxCenterOffsetX || offY > OVAL_RULES.maxCenterOffsetY || !inside) {
    // Point at the axis that is furthest out; both words when both are off.
    const horizontal = Math.abs(signedX) > Math.abs(signedY);
    const direction: FaceDirection = horizontal
      ? signedX < 0
        ? 'MOVE_LEFT'
        : 'MOVE_RIGHT'
      : signedY < 0
        ? 'MOVE_DOWN'
        : 'MOVE_UP';
    const hint =
      direction === 'MOVE_LEFT'
        ? 'Move slightly left'
        : direction === 'MOVE_RIGHT'
          ? 'Move slightly right'
          : direction === 'MOVE_UP'
            ? 'Move slightly up'
            : 'Move slightly down';
    const extra = horizontal
      ? Math.abs(signedY) > OVAL_RULES.maxCenterOffsetY
        ? signedY < 0
          ? ' and down'
          : ' and up'
        : ''
      : Math.abs(signedX) > OVAL_RULES.maxCenterOffsetX
        ? signedX < 0
          ? ' and left'
          : ' and right'
        : '';
    return {
      ok: false,
      message: `Face is not centred. ${hint}${extra} to sit inside the circle.`,
      direction,
      hint: `${hint}${extra}`,
      ...base,
    };
  }
  return {
    ok: true,
    message: 'Face is inside the circle.',
    direction: 'HOLD_STILL',
    hint: 'Hold still',
    ...base,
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
  direction: FaceDirection;
  hint: string;
  centerOffsetX: number | null;
  centerOffsetY: number | null;
  offsetX: number | null;
  offsetY: number | null;
  sizeRatio: number | null;
}

/** Checks a capture before showing the preview / saving: face present and centred. */
export async function checkFace(_user: SessionUser, input: CheckInput): Promise<FaceCheckResult> {
  // Box-only detection: the live guide only needs position + size, and skipping
  // the landmarks/descriptor makes auto-detect respond in under a second.
  const described = await detectFaceBox(input.image);
  if (!described.faceFound) {
    return {
      faceFound: false,
      centered: false,
      message: 'No face detected. Put your head inside the circle.',
      direction: 'NO_FACE',
      hint: 'Put your head inside the circle',
      centerOffsetX: null,
      centerOffsetY: null,
      offsetX: null,
      offsetY: null,
      sizeRatio: null,
    };
  }
  const oval = checkOval(described);
  return {
    faceFound: true,
    centered: oval.ok,
    message: oval.message,
    direction: oval.direction,
    hint: oval.hint,
    centerOffsetX: oval.centerOffsetX,
    centerOffsetY: oval.centerOffsetY,
    offsetX: oval.offsetX,
    offsetY: oval.offsetY,
    sizeRatio: oval.sizeRatio,
  };
}

export async function enroll(user: SessionUser, input: EnrollInput): Promise<EnrollmentStatus> {
  const described = await describeFace(input.image);
  if (!described.faceFound || !described.descriptor) {
    throw validationFailed([
      {
        path: 'image',
        message: 'No face detected. Take another photo with good lighting.',
      },
    ]);
  }
  const oval = checkOval(described);
  if (!oval.ok) {
    throw validationFailed([{ path: 'image', message: oval.message }]);
  }

  // Mandatory AI face analysis: the vision model must confirm this is one clear,
  // uncropped, well-lit human face. No verdict = no enrolment.
  const ai = await analyseEnrollFace(input.image).catch(() => null);
  if (!ai) {
    throw validationFailed(
      [
        {
          path: 'image',
          message: 'AI face analysis did not answer. Check the connection and try again.',
        },
      ],
      'AI face analysis required',
    );
  }
  if (!ai.isFace || ai.quality !== 'GOOD') {
    throw validationFailed(
      [
        {
          path: 'image',
          message: `Face not accepted${ai.reason ? `: ${ai.reason}` : ''}. Keep the whole face in frame in good light.`,
        },
      ],
      'Face not accepted by AI check',
    );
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
    metadata: { aiVerdict: 'GOOD', aiConfidence: ai.confidence },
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
    throw conflict('Your face is not enrolled yet. Enrol your face first.');
  }

  const stored = decryptField(row.descriptorEnc);
  const result = await matchEnrollment(stored, input.image, env.FACE_MATCH_THRESHOLD);

  if (!result.faceFound) {
    return {
      matched: false,
      distance: null,
      threshold: result.threshold,
      message: 'No face detected in the image.',
    };
  }

  return {
    matched: result.match,
    distance: result.distance,
    threshold: result.threshold,
    message: result.match
      ? 'Face matched.'
      : `Face did not match (distance ${result.distance}, limit ${result.threshold}).`,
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
    return { matched: false, employeeId: null, message: 'No active mechanics with an enrolled face' };
  }
  const described = await describeFace(image);
  if (!described.faceFound || !described.descriptor) {
    return { matched: false, employeeId: null, message: 'No face detected in the image.' };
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
      message: 'Face did not match an active mechanic.',
    };
  }
  return { matched: true, employeeId: best.employeeId, message: 'Face matched.' };
}

export { notFound };
