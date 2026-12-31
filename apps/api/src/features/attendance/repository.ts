import type { AttendanceState } from '@mr/shared';
import { prisma } from '../../db.js';

export interface EmployeeWithBranch {
  id: string;
  fullName: string;
  role: string;
  pinHash: string | null;
  branchId: string;
  branchCode: string;
  branchName: string;
  latitude: number;
  longitude: number;
  geofenceRadiusM: number;
  authorizedDeviceId: string | null;
  deviceName: string | null;
}

export interface BranchRow {
  id: string;
  code: string;
  name: string;
  latitude: number;
  longitude: number;
  geofenceRadiusM: number;
}

export { workDateFor } from '../../time.js';

function shapeBranch(b: {
  id: string;
  code: string;
  name: string;
  latitude: number;
  longitude: number;
  geofenceRadiusM: number;
}): BranchRow {
  return {
    id: b.id,
    code: b.code,
    name: b.name,
    latitude: Number(b.latitude),
    longitude: Number(b.longitude),
    geofenceRadiusM: b.geofenceRadiusM,
  };
}

export const attendanceRepository = {
  async findEmployee(employeeId: string): Promise<EmployeeWithBranch | null> {
    const employee = await prisma.employee.findUnique({
      where: { id: employeeId },
      include: { branch: true },
    });
    if (!employee) return null;
    return {
      id: employee.id,
      fullName: employee.fullName,
      role: employee.role,
      pinHash: employee.pinHash,
      branchId: employee.branchId,
      branchCode: employee.branch.code,
      branchName: employee.branch.name,
      latitude: Number(employee.branch.latitude),
      longitude: Number(employee.branch.longitude),
      geofenceRadiusM: employee.branch.geofenceRadiusM,
      authorizedDeviceId: employee.authorizedDeviceId,
      deviceName: employee.deviceName,
    };
  },

  async findBranchByCode(code: string): Promise<BranchRow | null> {
    const b = await prisma.branch.findUnique({ where: { code } });
    return b ? shapeBranch(b) : null;
  },

  async listBranches(): Promise<BranchRow[]> {
    const rows = await prisma.branch.findMany({ orderBy: { code: 'asc' } });
    return rows.map(shapeBranch);
  },

  findForDate(employeeId: string, workDate: Date) {
    return prisma.attendanceRecord.findUnique({
      where: { employeeId_workDate: { employeeId, workDate } },
    });
  },

  openForDate(employeeId: string, workDate: Date) {
    return prisma.attendanceRecord.findFirst({
      where: { employeeId, workDate, clockOutAt: null },
    });
  },

  create(data: {
    employeeId: string;
    workDate: Date;
    state: AttendanceState;
    method: 'FACE' | 'PIN' | 'MANUAL' | 'BIOMETRIC';
    clockInAt: Date | null;
    geofenceDistanceM: number | null;
    lateMinutes: number;
    branchId?: string | null;
    coverMode?: string | null;
    faceImageEnc?: string | null;
    deviceId?: string | null;
    clockInLat?: number | null;
    clockInLon?: number | null;
    clockInAccuracyM?: number | null;
    aiVerdict?: string | null;
    aiConfidence?: number | null;
    aiReason?: string | null;
  }) {
    return prisma.attendanceRecord.create({ data });
  },

  upsertManual(id: string, state: string) {
    return prisma.attendanceRecord.update({
      where: { id },
      data: { state, method: 'MANUAL' },
    });
  },

  close(
    recordId: string,
    clockOutAt: Date,
    overtimeMinutes = 0,
    extra: {
      clockOutLat?: number | null;
      clockOutLon?: number | null;
      clockOutAccuracyM?: number | null;
      clockOutDistanceM?: number | null;
      workedMinutes?: number | null;
      clockOutAiVerdict?: string | null;
      clockOutAiConfidence?: number | null;
      clockOutAiReason?: string | null;
      clockOutFaceImageEnc?: string | null;
    } = {},
  ) {
    return prisma.attendanceRecord.update({
      where: { id: recordId, clockOutAt: null },
      data: { clockOutAt, overtimeMinutes, ...extra },
    });
  },

  bindDevice(employeeId: string, deviceId: string) {
    // Compare and bind in one statement; concurrent credentials cannot overwrite one another.
    return prisma.employee.updateMany({
      where: {
        id: employeeId,
        OR: [{ authorizedDeviceId: null }, { authorizedDeviceId: deviceId }],
      },
      data: { authorizedDeviceId: deviceId, deviceName: null },
    });
  },

  clearDevice(employeeId: string) {
    return prisma.employee.update({
      where: { id: employeeId },
      data: { authorizedDeviceId: null, deviceName: null },
      select: { id: true },
    });
  },

  listRecords(params: {
    from: Date;
    to: Date;
    branchCode?: string;
    branchIds?: string[];
    employeeId?: string;
  }) {
    return prisma.attendanceRecord.findMany({
      where: {
        workDate: { gte: params.from, lte: params.to },
        ...(params.employeeId ? { employeeId: params.employeeId } : {}),
        ...(params.branchCode ? { employee: { branch: { code: params.branchCode } } } : {}),
        ...(params.branchIds && !params.branchIds.includes('*')
          ? {
              OR: [
                { employee: { branchId: { in: params.branchIds } } },
                { branchId: { in: params.branchIds } },
              ],
            }
          : {}),
      },
      include: {
        employee: {
          select: {
            id: true,
            fullName: true,
            role: true,
            branch: { select: { code: true, name: true } },
          },
        },
      },
      orderBy: [{ workDate: 'desc' }, { createdAt: 'desc' }],
      take: 2000,
    });
  },

  async countsForDate(workDate: Date, branchId?: string) {
    const [headcount, grouped] = await Promise.all([
      prisma.employee.count({
        where: { status: 'ACTIVE', ...(branchId ? { branchId } : {}) },
      }),
      prisma.attendanceRecord.groupBy({
        by: ['state'],
        where: { workDate, ...(branchId ? { employee: { branchId } } : {}) },
        _count: { _all: true },
      }),
    ]);
    const byState = new Map(grouped.map((row) => [row.state, row._count._all]));
    const present = (byState.get('PRESENT') ?? 0) + (byState.get('LATE') ?? 0);
    return {
      headcount,
      present,
      late: byState.get('LATE') ?? 0,
      onMc: byState.get('ON_MC') ?? 0,
      absent: Math.max(
        headcount - present - (byState.get('ON_MC') ?? 0) - (byState.get('LEAVE') ?? 0),
        0,
      ),
    };
  },
};
