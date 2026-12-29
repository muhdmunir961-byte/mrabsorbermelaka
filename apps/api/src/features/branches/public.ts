/* eslint-disable @typescript-eslint/require-await */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../../db.js';
import { parseInput } from '../../validate.js';
import { workDateFor } from '../../time.js';
import { recordAudit } from '../audit/service.js';
import { env } from '../../env.js';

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
    if (!branch) throw Object.assign(new Error('Cawangan tidak dijumpai'), { statusCode: 404 });
    const today = workDateFor();
    const [activeNow, reviews] = await Promise.all([
      prisma.attendanceRecord.count({
        where: { workDate: today, clockOutAt: null, clockInAt: { not: null } },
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
        return reply
          .code(401)
          .send({
            error: {
              code: 'UNAUTHENTICATED',
              message: 'Log masuk Google dahulu untuk beri rating.',
            },
          });
      }
      const { code } = parseInput(BranchCodeParams, request.params);
      const input = parseInput(ReviewInput, request.body);
      const branch = await prisma.branch.findUnique({ where: { code } });
      if (!branch)
        return reply
          .code(404)
          .send({ error: { code: 'NOT_FOUND', message: 'Cawangan tidak dijumpai' } });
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
        return reply
          .code(401)
          .send({
            error: {
              code: 'UNAUTHENTICATED',
              message: 'Log masuk Google dahulu untuk minta temujanji.',
            },
          });
      }
      const { code } = parseInput(BranchCodeParams, request.params);
      const input = parseInput(AppointmentRequestInput, request.body);
      const branch = await prisma.branch.findUnique({ where: { code } });
      if (!branch)
        return reply
          .code(404)
          .send({ error: { code: 'NOT_FOUND', message: 'Cawangan tidak dijumpai' } });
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
