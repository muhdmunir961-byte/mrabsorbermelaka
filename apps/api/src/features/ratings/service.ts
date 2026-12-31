import { createHash, randomBytes } from 'node:crypto';
import type { RatingFollowUpInput, RatingSubmitInput, RatingTokenInput } from '@mr/shared';
import type { SessionUser } from '../../auth/session.js';
import { prisma } from '../../db.js';
import { conflict, notFound } from '../../errors.js';
import { recordAudit } from '../audit/service.js';
import { notifyEmployees } from '../notifications/service.js';
import { analyseReview } from '../ai/service.js';

const TOKEN_TTL_DAYS = 7;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Human-typeable token: XXXX-XXXX-XXXX-XXXX-XXXX. Only its hash is stored. */
function generateToken(): string {
  const bytes = randomBytes(20);
  let out = '';
  for (let i = 0; i < 20; i += 1) {
    if (i > 0 && i % 4 === 0) out += '-';
    out += ALPHABET[(bytes[i] ?? 0) % ALPHABET.length];
  }
  return out;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token.trim().toUpperCase()).digest('hex');
}

const withJob = {
  job: {
    select: {
      id: true,
      branchId: true,
      assigneeId: true,
      serviceType: { select: { name: true } },
      vehicle: {
        select: {
          plateNumber: true,
          model: true,
          customer: { select: { name: true, phone: true } },
        },
      },
    },
  },
} as const;

interface TokenWithJob {
  id: string;
  jobId: string;
  state: string;
  expiresAt: Date;
  createdAt: Date;
  job: {
    id: string;
    branchId: string;
    assigneeId: string | null;
    serviceType: { name: string };
    vehicle: {
      plateNumber: string;
      model: string;
      customer: { name: string; phone: string | null };
    };
  };
}

function toPublicToken(row: TokenWithJob) {
  return {
    id: row.id,
    jobId: row.jobId,
    plateNumber: row.job.vehicle.plateNumber,
    vehicleModel: row.job.vehicle.model,
    serviceName: row.job.serviceType.name,
    customerName: row.job.vehicle.customer.name,
    customerPhone: row.job.vehicle.customer.phone,
    state: row.state,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Creates (or reuses) an active rating token for a completed job. */
export async function ensureRatingTokenForJob(
  jobId: string,
  createdById?: string,
  days = TOKEN_TTL_DAYS,
) {
  const existing = await prisma.ratingToken.findFirst({
    where: { jobId, state: 'ACTIVE', expiresAt: { gt: new Date() } },
    include: withJob,
  });
  if (existing) return { token: null, record: existing };

  const token = generateToken();
  const created = await prisma.ratingToken.create({
    data: {
      jobId,
      tokenHash: hashToken(token),
      state: 'ACTIVE',
      expiresAt: new Date(Date.now() + days * 86_400_000),
      createdById: createdById ?? null,
    },
    include: withJob,
  });
  return { token, record: created };
}

export async function issueRatingToken(user: SessionUser, jobId: string, input: RatingTokenInput) {
  const job = await prisma.job.findUnique({ where: { id: jobId } });
  if (!job) throw notFound('Job tidak dijumpai');
  if (job.status !== 'COMPLETED') throw conflict('QR rating hanya untuk job yang sudah siap');

  await prisma.ratingToken.updateMany({
    where: { jobId, state: 'ACTIVE' },
    data: { state: 'REVOKED' },
  });
  const token = generateToken();
  const created = await prisma.ratingToken.create({
    data: {
      jobId,
      tokenHash: hashToken(token),
      state: 'ACTIVE',
      expiresAt: new Date(Date.now() + input.expiresInDays * 86_400_000),
      createdById: user.employeeId,
    },
    include: withJob,
  });
  await recordAudit({
    actor: user,
    action: 'RATING_QR_ISSUED',
    entityType: 'Job',
    entityId: jobId,
    metadata: { expiresInDays: input.expiresInDays },
  });
  return { ...toPublicToken(created), token };
}

export async function listRatingTokens() {
  const rows = await prisma.ratingToken.findMany({
    include: {
      ...withJob,
      rating: { select: { id: true, overallScore: true, contactedAt: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const now = Date.now();
  return rows.map((row) => ({
    ...toPublicToken(row),
    effectiveState:
      row.state === 'ACTIVE' && row.expiresAt.getTime() <= now ? 'EXPIRED' : row.state,
    rating: row.rating,
  }));
}

export async function revokeRatingToken(user: SessionUser, tokenId: string) {
  const row = await prisma.ratingToken.findUnique({ where: { id: tokenId } });
  if (!row) throw notFound('Token rating tidak dijumpai');
  await prisma.ratingToken.update({ where: { id: tokenId }, data: { state: 'REVOKED' } });
  await recordAudit({
    actor: user,
    action: 'RATING_QR_REVOKED',
    entityType: 'RatingToken',
    entityId: tokenId,
  });
  return { id: tokenId, state: 'REVOKED' };
}

/** Public: load a rating token by raw token string. Does not consume it. */
export async function getPublicToken(rawToken: string) {
  const row = await prisma.ratingToken.findUnique({
    where: { tokenHash: hashToken(rawToken) },
    include: withJob,
  });
  if (!row) throw notFound('Pautan rating tidak dijumpai');
  const now = Date.now();
  const effectiveState =
    row.state === 'ACTIVE' && row.expiresAt.getTime() <= now ? 'EXPIRED' : row.state;
  const rating = await prisma.customerRating.findUnique({ where: { tokenId: row.id } });
  return {
    ...toPublicToken(row),
    effectiveState,
    rating: rating
      ? {
          overallScore: rating.overallScore,
          mechanicScore: rating.mechanicScore,
          timeScore: rating.timeScore,
          cleanlinessScore: rating.cleanlinessScore,
          valueScore: rating.valueScore,
          comment: rating.comment,
          createdAt: rating.createdAt.toISOString(),
        }
      : null,
  };
}

/** Public: submit the one-time rating. */
export async function submitRating(rawToken: string, input: RatingSubmitInput) {
  const row = await prisma.ratingToken.findUnique({
    where: { tokenHash: hashToken(rawToken) },
    include: withJob,
  });
  if (!row) throw notFound('Pautan rating tidak dijumpai');
  if (row.state !== 'ACTIVE') throw conflict('Pautan rating ini tidak lagi aktif');
  if (row.expiresAt.getTime() <= Date.now()) {
    await prisma.ratingToken.update({ where: { id: row.id }, data: { state: 'EXPIRED' } });
    throw conflict('Pautan rating sudah tamat tempoh');
  }

  const created = await prisma.$transaction(async (tx) => {
    const updated = await tx.ratingToken.updateMany({
      where: { id: row.id, state: 'ACTIVE' },
      data: { state: 'USED' },
    });
    if (updated.count === 0) throw conflict('Pautan rating ini sudah digunakan');
    return tx.customerRating.create({
      data: {
        jobId: row.jobId,
        tokenId: row.id,
        overallScore: input.overallScore,
        mechanicScore: input.mechanicScore,
        timeScore: input.timeScore,
        cleanlinessScore: input.cleanlinessScore,
        valueScore: input.valueScore,
        comment: input.comment ?? null,
        customerName: input.customerName ?? row.job.vehicle.customer.name,
        phone: input.phone ?? row.job.vehicle.customer.phone ?? null,
        photoData: input.photoData ?? null,
        branchId: row.job.branchId,
      },
    });
  });

  // AI reads the review: sentiment, topic tags, one-line summary and a reply draft.
  const analysis = await analyseReview({
    stars: input.overallScore,
    comment: input.comment ?? null,
  }).catch(() => null);
  if (analysis) {
    await prisma.customerRating
      .update({
        where: { id: created.id },
        data: {
          sentiment: analysis.sentiment,
          aiTags: analysis.tags.join(',') || null,
          aiSummary: analysis.summary || null,
          aiReply: analysis.reply || null,
          analysedAt: new Date(),
        },
      })
      .catch(() => null);
  }

  await recordAudit({
    actor: null,
    action: 'RATING_SUBMITTED',
    entityType: 'Job',
    entityId: row.jobId,
    metadata: { overallScore: input.overallScore },
  });

  if (input.overallScore <= 2) {
    const managers = await prisma.employee.findMany({
      where: {
        status: 'ACTIVE',
        role: { in: ['FOREMAN', 'ADMIN_HR', 'OWNER', 'PRODUCER'] },
        branchId: row.job.branchId,
      },
      select: { id: true },
    });
    const recipients = new Set(managers.map((m) => m.id));
    if (row.job.assigneeId) recipients.add(row.job.assigneeId);
    await notifyEmployees([...recipients], {
      kind: 'LOW_RATING',
      title: `Rating ${input.overallScore} bintang · ${row.job.vehicle.plateNumber}`,
      body: input.comment
        ? `Pelanggan: ${input.comment.slice(0, 160)}`
        : 'Pelanggan beri rating rendah. Sila hubungi pelanggan.',
    });
  }

  return {
    id: created.id,
    overallScore: created.overallScore,
    createdAt: created.createdAt.toISOString(),
  };
}

/** Branch QR reviews submitted by signed-in customers. */
export async function listBranchReviews() {
  const rows = await prisma.branchReview.findMany({
    include: { branch: { select: { code: true, name: true } } },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  return rows.map((row) => ({
    id: row.id,
    branchCode: row.branch.code,
    branchName: row.branch.name,
    stars: row.stars,
    feedback: row.feedback,
    customerName: row.customerName,
    customerEmail: row.customerEmail,
    photoData: row.photoData,
    mechanicId: row.mechanicId,
    mechanicName: row.mechanicName,
    source: row.source,
    plateNumber: row.plateNumber,
    sentiment: row.sentiment,
    aiTags: row.aiTags,
    aiSummary: row.aiSummary,
    aiReply: row.aiReply,
    analysedAt: row.analysedAt ? row.analysedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function listRatings() {
  const rows = await prisma.customerRating.findMany({
    include: {
      job: {
        select: {
          id: true,
          assigneeId: true,
          branch: { select: { code: true } },
          serviceType: { select: { name: true } },
          vehicle: { select: { plateNumber: true, model: true } },
          assignee: { select: { id: true, fullName: true } },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  return rows.map((row) => ({
    id: row.id,
    jobId: row.jobId,
    plateNumber: row.job.vehicle.plateNumber,
    vehicleModel: row.job.vehicle.model,
    branchCode: row.job.branch.code,
    serviceName: row.job.serviceType.name,
    assigneeId: row.job.assigneeId,
    assigneeName: row.job.assignee?.fullName ?? null,
    overallScore: row.overallScore,
    mechanicScore: row.mechanicScore,
    timeScore: row.timeScore,
    cleanlinessScore: row.cleanlinessScore,
    valueScore: row.valueScore,
    comment: row.comment,
    photoData: row.photoData,
    customerName: row.customerName,
    phone: row.phone,
    contactedAt: row.contactedAt ? row.contactedAt.toISOString() : null,
    followUpNote: row.followUpNote,
    sentiment: row.sentiment,
    aiTags: row.aiTags,
    aiSummary: row.aiSummary,
    aiReply: row.aiReply,
    analysedAt: row.analysedAt ? row.analysedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function markRatingFollowUp(
  user: SessionUser,
  ratingId: string,
  input: RatingFollowUpInput,
) {
  const existing = await prisma.customerRating.findUnique({ where: { id: ratingId } });
  if (!existing) throw notFound('Rating tidak dijumpai');
  const updated = await prisma.customerRating.update({
    where: { id: ratingId },
    data: { contactedAt: new Date(), followUpNote: input.note ?? null },
  });
  await recordAudit({
    actor: user,
    action: 'RATING_FOLLOWED_UP',
    entityType: 'CustomerRating',
    entityId: ratingId,
  });
  return {
    id: updated.id,
    contactedAt: updated.contactedAt ? updated.contactedAt.toISOString() : null,
    followUpNote: updated.followUpNote,
  };
}

/** Runs the AI analysis on one branch review and stores the result. */
export async function analyseBranchReview(reviewId: string) {
  const row = await prisma.branchReview.findUnique({
    where: { id: reviewId },
    include: { branch: { select: { name: true } } },
  });
  if (!row) throw notFound('Review not found');
  const analysis = await analyseReview({
    stars: row.stars,
    comment: row.feedback,
    branchName: row.branch.name,
    mechanicName: row.mechanicName,
  });
  if (!analysis) throw conflict('AI is not configured or did not answer');
  const updated = await prisma.branchReview.update({
    where: { id: reviewId },
    data: {
      sentiment: analysis.sentiment,
      aiTags: analysis.tags.join(',') || null,
      aiSummary: analysis.summary || null,
      aiReply: analysis.reply || null,
      analysedAt: new Date(),
    },
  });
  return {
    id: updated.id,
    sentiment: updated.sentiment,
    aiTags: updated.aiTags,
    aiSummary: updated.aiSummary,
    aiReply: updated.aiReply,
    analysedAt: updated.analysedAt ? updated.analysedAt.toISOString() : null,
  };
}

/** Analyses every branch review that has not been read by the AI yet. */
export async function analysePendingReviews(limit = 20) {
  const rows = await prisma.branchReview.findMany({
    where: { analysedAt: null },
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: { branch: { select: { name: true } } },
  });
  let done = 0;
  for (const row of rows) {
    const analysis = await analyseReview({
      stars: row.stars,
      comment: row.feedback,
      branchName: row.branch.name,
      mechanicName: row.mechanicName,
    });
    if (!analysis) break;
    await prisma.branchReview.update({
      where: { id: row.id },
      data: {
        sentiment: analysis.sentiment,
        aiTags: analysis.tags.join(',') || null,
        aiSummary: analysis.summary || null,
        aiReply: analysis.reply || null,
        analysedAt: new Date(),
      },
    });
    done += 1;
  }
  return { analysed: done, pending: rows.length - done };
}
