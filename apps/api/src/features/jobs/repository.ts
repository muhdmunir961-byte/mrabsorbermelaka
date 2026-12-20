import type { JobStatus } from '@mr/shared';
import { prisma } from '../../db.js';

const withRelations = {
  vehicle: {
    select: {
      plateNumber: true,
      model: true,
      customer: { select: { id: true, name: true, phone: true } },
    },
  },
  serviceType: { select: { name: true } },
  branch: { select: { code: true } },
} as const;

export type JobRow = Awaited<ReturnType<typeof jobRepository.listByStatus>>[number];

export const jobRepository = {
  listByStatus(status: JobStatus[], branchCode?: string) {
    return prisma.job.findMany({
      where: {
        status: { in: status },
        ...(branchCode ? { branch: { code: branchCode } } : {}),
      },
      include: withRelations,
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
  },

  listAll(branchCode?: string) {
    return prisma.job.findMany({
      where: branchCode ? { branch: { code: branchCode } } : {},
      include: withRelations,
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  },

  findById(id: string) {
    return prisma.job.findUnique({ where: { id }, include: withRelations });
  },

  create(data: {
    branchId: string;
    vehicleId: string;
    serviceTypeId: string;
    assigneeId: string | null;
    priceSen: number;
    commissionSen: number;
    estimatedMinutes: number;
    priority: string;
    notes: string | null;
    bay: string | null;
  }) {
    return prisma.job.create({ data, include: withRelations });
  },

  update(
    id: string,
    data: {
      status?: JobStatus;
      progressPct?: number;
      startedAt?: Date;
      completedAt?: Date;
      assigneeId?: string | null;
      bay?: string | null;
      priority?: string;
      serviceTypeId?: string;
      priceSen?: number;
      estimatedMinutes?: number;
      commissionSen?: number;
      notes?: string | null;
    },
  ) {
    return prisma.job.update({ where: { id }, data, include: withRelations });
  },

  /** Commission earned by one employee since a given instant. */
  async commissionSince(employeeId: string, since: Date): Promise<number> {
    const result = await prisma.job.aggregate({
      where: { assigneeId: employeeId, status: 'COMPLETED', completedAt: { gte: since } },
      _sum: { commissionSen: true },
    });
    return result._sum.commissionSen ?? 0;
  },

  countAssigned(employeeId: string) {
    return prisma.job.count({
      where: { assigneeId: employeeId, status: { in: ['ASSIGNED', 'IN_PROGRESS', 'BLOCKED'] } },
    });
  },
};
