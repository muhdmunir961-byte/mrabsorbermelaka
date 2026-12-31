/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { createHash, createHmac } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../../db.js';
import { parseInput } from '../../validate.js';
import { workDateFor } from '../../time.js';
import { recordAudit } from '../audit/service.js';
import { env } from '../../env.js';
import { matchCounterFace } from '../face/service.js';
import { notifyEmployees } from '../notifications/service.js';
import { sendTelegramText } from '../telegram/service.js';
import { analyseReview } from '../ai/service.js';

const BranchCodeParams = z.object({ code: z.string().min(2).max(40) }).strict();

const ReviewInput = z
  .object({
    stars: z.int().min(1).max(5),
    feedback: z.string().trim().max(1000).optional(),
    photoData: z
      .string()
      .max(1_500_000)
      .regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/)
      .optional(),
    customerName: z.string().trim().max(120).optional(),
  })
  .strict();

const AppointmentRequestInput = z
  .object({
    customerName: z.string().trim().min(2).max(120),
    phone: z.string().trim().max(30).optional(),
    plateNumber: z.string().trim().min(2).max(16),
    vehicleModel: z.string().trim().min(1).max(80),
    serviceName: z.string().trim().min(1).max(120),
    scheduledAt: z.iso.datetime({ offset: true }),
    notes: z.string().trim().max(500).optional(),
  })
  .strict();

interface CustomerSession {
  customerId: string;
  email: string;
}

function readCustomer(request: FastifyRequest): CustomerSession | null {
  const raw = request.cookies['mr_customer'];
  if (!raw) return null;
  try {
    const [body, sig] = raw.split('.');
    if (!body || !sig) return null;
    const expected = createHmac('sha256', env.SESSION_SECRET).update(body).digest('base64url');
    if (expected !== sig) return null;
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      customerId?: string;
      email?: string;
      exp?: number;
    };
    if (!parsed.customerId || !parsed.email || !parsed.exp || parsed.exp < Date.now()) return null;
    return { customerId: parsed.customerId, email: parsed.email };
  } catch {
    return null;
  }
}

/**
 * Public customer portal routes: a customer scans the branch QR, signs in with
 * Google (customer session cookie), then reviews the branch and requests an
 * appointment. Rate limited and strictly validated.
 */
export const publicRoutes: FastifyPluginAsync = async (app) => {
  app.get('/me', async (request) => {
    const customer = readCustomer(request);
    if (!customer) return { signedIn: false };
    const account = await prisma.customerAccount.findUnique({
      where: { id: customer.customerId },
      select: { id: true, email: true, name: true },
    });
    if (!account) return { signedIn: false };
    const employee = await prisma.employee.findFirst({
      where: { email: account.email },
      select: { id: true, role: true },
    });
    return {
      signedIn: true,
      email: account.email,
      name: account.name,
      isEmployee: Boolean(employee),
    };
  });

  app.get('/branch/:code', async (request) => {
    const { code } = parseInput(BranchCodeParams, request.params);
    const branch = await prisma.branch.findUnique({ where: { code } });
    if (!branch) throw Object.assign(new Error('Branch not found'), { statusCode: 404 });
    const today = workDateFor();
    const [activeNow, reviews] = await Promise.all([
      prisma.attendanceRecord.count({
        where: {
          workDate: today,
          clockOutAt: null,
          clockInAt: { not: null },
          OR: [{ branchId: branch.id }, { branchId: null, employee: { branchId: branch.id } }],
        },
      }),
      prisma.branchReview.findMany({
        where: { branchId: branch.id, stars: { gte: 3 } },
        orderBy: { createdAt: 'desc' },
        take: 40,
        select: {
          id: true,
          stars: true,
          feedback: true,
          customerName: true,
          photoData: true,
          createdAt: true,
        },
      }),
    ]);
    const average =
      reviews.length > 0 ? reviews.reduce((sum, r) => sum + r.stars, 0) / reviews.length : 0;
    return {
      branch: {
        code: branch.code,
        name: branch.name,
        latitude: branch.latitude,
        longitude: branch.longitude,
      },
      staffActiveNow: activeNow,
      average,
      reviewCount: reviews.length,
      reviews: reviews.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    };
  });

  app.post(
    '/branch/:code/reviews',
    { config: { rateLimit: { max: 30, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      const customer = readCustomer(request);
      if (!customer) {
        return reply.code(401).send({
          error: {
            code: 'UNAUTHENTICATED',
            message: 'Sign in with Google first to leave a rating.',
          },
        });
      }
      const { code } = parseInput(BranchCodeParams, request.params);
      const input = parseInput(ReviewInput, request.body);
      const branch = await prisma.branch.findUnique({ where: { code } });
      if (!branch)
        return reply
          .code(404)
          .send({ error: { code: 'NOT_FOUND', message: 'Branch not found' } });
      const account = await prisma.customerAccount.findUnique({
        where: { id: customer.customerId },
        select: { id: true, name: true },
      });
      const review = await prisma.branchReview.create({
        data: {
          branchId: branch.id,
          customerId: account?.id ?? null,
          customerEmail: customer.email,
          customerName: input.customerName ?? account?.name ?? null,
          stars: input.stars,
          feedback: input.feedback ?? null,
          photoData: input.photoData ?? null,
        },
      });
      const analysis = await analyseReview({
        stars: input.stars,
        comment: input.feedback ?? null,
        branchName: branch.name,
      }).catch(() => null);
      if (analysis) {
        await prisma.branchReview
          .update({
            where: { id: review.id },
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
        action: 'BRANCH_REVIEW',
        entityType: 'BranchReview',
        entityId: review.id,
        metadata: { branch: code, stars: input.stars, hasPhoto: Boolean(input.photoData) },
      });
      return reply.code(201).send({
        id: review.id,
        stars: review.stars,
        createdAt: review.createdAt.toISOString(),
      });
    },
  );

  app.post(
    '/branch/:code/appointments',
    { config: { rateLimit: { max: 20, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      const customer = readCustomer(request);
      if (!customer) {
        return reply.code(401).send({
          error: {
            code: 'UNAUTHENTICATED',
            message: 'Sign in with Google first to request an appointment.',
          },
        });
      }
      const { code } = parseInput(BranchCodeParams, request.params);
      const input = parseInput(AppointmentRequestInput, request.body);
      const branch = await prisma.branch.findUnique({ where: { code } });
      if (!branch)
        return reply
          .code(404)
          .send({ error: { code: 'NOT_FOUND', message: 'Branch not found' } });
      const row = await prisma.appointment.create({
        data: {
          branchId: branch.id,
          customerName: input.customerName,
          phone: input.phone ?? null,
          customerEmail: customer.email,
          plateNumber: input.plateNumber.toUpperCase(),
          vehicleModel: input.vehicleModel,
          serviceName: input.serviceName,
          scheduledAt: new Date(input.scheduledAt),
          status: 'BOOKED',
          source: 'CUSTOMER',
          notes: input.notes ?? null,
        },
      });
      await recordAudit({
        actor: null,
        action: 'APPOINTMENT_REQUESTED',
        entityType: 'Appointment',
        entityId: row.id,
        metadata: { branch: code, plate: row.plateNumber },
      });
      return reply.code(201).send({ id: row.id, status: row.status });
    },
  );
};

export const COUNTER_REVIEW_COOLDOWN_MS = 3 * 60_000;
const CounterQuery = z.object({ token: z.string().trim().min(6).max(80) }).strict();
const CounterReviewInput = z
  .object({
    token: z.string().trim().min(6).max(80),
    stars: z.int().min(1).max(5),
    feedback: z.string().trim().max(1000).optional(),
    mechanicId: z.uuid().optional(),
    jobId: z.uuid().optional(),
  })
  .strict();
const CounterFaceInput = z
  .object({ token: z.string().trim().min(6).max(80), image: z.string().max(2_500_000) })
  .strict();

async function counterBranch(token: string) {
  const branch = await prisma.branch.findUnique({ where: { counterToken: token } });
  if (!branch) {
    throw Object.assign(new Error('This counter QR is not recognised or has been replaced'), {
      statusCode: 404,
    });
  }
  return branch;
}

/**
 * Counter rating QR: the printed token identifies the branch and authorises the
 * customer to rate without signing in. Lists today's active mechanics at that
 * branch so the customer taps who worked on the car, then rates straight away.
 */
export const counterRoutes: FastifyPluginAsync = async (app) => {
  app.get(
    '/branch',
    { config: { rateLimit: { max: 90, timeWindow: '1 minute' } } },
    async (request) => {
      const { token } = parseInput(CounterQuery, request.query);
      const branch = await counterBranch(token);
      const today = workDateFor();
      const records = await prisma.attendanceRecord.findMany({
        where: { workDate: today, clockInAt: { not: null } },
        include: {
          employee: {
            select: {
              id: true,
              fullName: true,
              role: true,
              avatarUrl: true,
              branchId: true,
              faceEnrollment: { select: { employeeId: true } },
            },
          },
        },
      });
      const seen = new Set<string>();
      const mechanics = records
        .filter((r) => r.employee.branchId === branch.id || r.branchId === branch.id)
        .filter((r) => !['ON_MC', 'LEAVE', 'ABSENT'].includes(r.state))
        .filter((r) => {
          if (seen.has(r.employee.id)) return false;
          seen.add(r.employee.id);
          return true;
        })
        .map((r) => ({
          id: r.employee.id,
          name: r.employee.fullName,
          role: r.employee.role,
          avatarUrl: r.employee.avatarUrl,
          hasFace: Boolean(r.employee.faceEnrollment),
          clockInAt: r.clockInAt ? r.clockInAt.toISOString() : null,
          stillWorking: !r.clockOutAt,
        }))
        .sort((a, b) => Number(b.stillWorking) - Number(a.stillWorking));
      const todayJobs = await prisma.job.findMany({
        where: { branchId: branch.id, createdAt: { gte: new Date(Date.now() - 36 * 3600_000) } },
        select: {
          id: true,
          assigneeId: true,
          status: true,
          vehicle: { select: { plateNumber: true, model: true } },
          serviceType: { select: { name: true } },
        },
        orderBy: [{ completedAt: 'desc' }, { createdAt: 'desc' }],
      });
      return {
        branch: { code: branch.code, name: branch.name },
        mechanics,
        jobs: todayJobs.map((j) => ({
          id: j.id,
          assigneeId: j.assigneeId,
          status: j.status,
          plateNumber: j.vehicle.plateNumber,
          vehicleModel: j.vehicle.model,
          serviceName: j.serviceType.name,
        })),
        reviewCount: await prisma.branchReview.count({ where: { branchId: branch.id } }),
      };
    },
  );

  // Face check at counter: returns which active mechanic matches the capture.
  app.post(
    '/face',
    { bodyLimit: 4_500_000, config: { rateLimit: { max: 30, timeWindow: '5 minutes' } } },
    async (request) => {
      const { token, image } = parseInput(CounterFaceInput, request.body);
      const branch = await counterBranch(token);
      const parsed = z
        .string()
        .max(2_500_000)
        .regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/)
        .safeParse(image);
      if (!parsed.success) {
        return { matched: false, employeeId: null, message: 'Invalid image format' };
      }
      const today = workDateFor();
      const records = await prisma.attendanceRecord.findMany({
        where: {
          workDate: today,
          clockInAt: { not: null },
          state: { notIn: ['ON_MC', 'LEAVE', 'ABSENT'] },
        },
        include: {
          employee: {
            select: {
              id: true,
              branchId: true,
              faceEnrollment: { select: { employeeId: true } },
            },
          },
        },
      });
      const eligible = records.filter(
        (r) =>
          (r.employee.branchId === branch.id || r.branchId === branch.id) &&
          r.employee.faceEnrollment,
      );
      return matchCounterFace(
        eligible.map((r) => ({ employeeId: r.employee.id })),
        parsed.data,
      );
    },
  );

  app.post(
    '/review',
    { config: { rateLimit: { max: 30, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      const input = parseInput(CounterReviewInput, request.body);
      const branch = await counterBranch(input.token);
      let mechanicName: string | null = null;
      let mechanicId: string | null = null;
      if (input.mechanicId) {
        const employee = await prisma.employee.findUnique({
          where: { id: input.mechanicId },
          select: { id: true, fullName: true, branchId: true },
        });
        if (!employee || employee.branchId !== branch.id) {
          return reply
            .code(400)
            .send({
              error: { code: 'VALIDATION_FAILED', message: 'That mechanic does not belong to this branch' },
            });
        }
        mechanicId = employee.id;
        mechanicName = employee.fullName;
      }
      let plateNumber: string | null = null;
      let jobId: string | null = null;
      if (input.jobId) {
        const job = await prisma.job.findUnique({
          where: { id: input.jobId },
          select: { id: true, branchId: true, vehicle: { select: { plateNumber: true } } },
        });
        if (!job || job.branchId !== branch.id) {
          return reply
            .code(400)
            .send({
              error: { code: 'VALIDATION_FAILED', message: 'That job does not belong to this branch' },
            });
        }
        jobId = job.id;
        plateNumber = job.vehicle.plateNumber;
      }
      const ipHash = createHash('sha256')
        .update(`${request.ip}:${env.SESSION_SECRET}`)
        .digest('hex');
      const recent = await prisma.branchReview.findFirst({
        where: {
          branchId: branch.id,
          ipHash,
          createdAt: { gte: new Date(Date.now() - COUNTER_REVIEW_COOLDOWN_MS) },
        },
        select: { id: true },
      });
      if (recent) {
        return reply
          .code(429)
          .send({
            error: { code: 'RATE_LIMITED', message: 'A rating was just submitted. Try again shortly.' },
          });
      }
      const review = await prisma.branchReview.create({
        data: {
          branchId: branch.id,
          customerId: null,
          customerEmail: null,
          customerName: null,
          stars: input.stars,
          feedback: input.feedback ?? null,
          mechanicId,
          mechanicName,
          jobId,
          plateNumber,
          ipHash,
          source: 'COUNTER',
        },
      });
      const analysis = await analyseReview({
        stars: input.stars,
        comment: input.feedback ?? null,
        branchName: branch.name,
        mechanicName,
      }).catch(() => null);
      if (analysis) {
        await prisma.branchReview
          .update({
            where: { id: review.id },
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
        action: 'COUNTER_REVIEW',
        entityType: 'BranchReview',
        entityId: review.id,
        metadata: {
          branch: branch.code,
          stars: input.stars,
          mechanicId,
          mechanicName,
          plateNumber,
        },
      });
      if (input.stars <= 2) {
        try {
          const managers = await prisma.employee.findMany({
            where: {
              status: 'ACTIVE',
              role: { in: ['FOREMAN', 'ADMIN_HR', 'OWNER', 'PRODUCER'] },
              branchId: branch.id,
            },
            select: { id: true },
          });
          const ids = new Set(managers.map((m) => m.id));
          if (mechanicId) ids.add(mechanicId);
          const title = `Rating ${input.stars}★ counter · ${plateNumber ?? branch.name}`;
          const body = input.feedback
            ? `Pelanggan: ${input.feedback.slice(0, 160)}`
            : 'A customer left a low rating at the counter.';
          await notifyEmployees([...ids], { kind: 'LOW_RATING', title, body });
          await sendTelegramText(`⚠️ ${title}\n${body}`);
        } catch {
          // alert failure must never block the customer's rating
        }
      }
      return reply.code(201).send({
        id: review.id,
        stars: review.stars,
        mechanicName,
        createdAt: review.createdAt.toISOString(),
      });
    },
  );
};
