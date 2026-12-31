import { prisma } from '../../db.js';

/** Default quota when admin has not saved one yet. */
export const DEFAULT_ANNUAL_LEAVE_DAYS = 21;

/**
 * Reads the company-wide annual leave quota from AppSetting (`company.annualLeave`),
 * falling back to the schema default.
 */
export async function readAnnualLeaveQuota(): Promise<number> {
  const row = await prisma.appSetting.findUnique({ where: { key: 'company.annualLeave' } });
  const parsed = row ? Number(row.value) : NaN;
  if (!Number.isFinite(parsed)) return DEFAULT_ANNUAL_LEAVE_DAYS;
  return Math.max(0, Math.min(120, Math.round(parsed)));
}

/**
 * Applies the quota to every employee's entitlement and to this year's balance
 * rows, creating a row for anyone who does not have one yet. Used when admin
 * changes the quota so existing staff see the new balance immediately.
 */
export async function leaveEntitlementFor(days: number, year = new Date().getFullYear()) {
  const quota = Math.max(0, Math.min(120, Math.round(days)));
  const employees = await prisma.employee.findMany({
    where: { status: 'ACTIVE' },
    select: { id: true },
  });
  await prisma.employee.updateMany({
    where: { status: 'ACTIVE' },
    data: { leaveEntitlementDays: quota },
  });
  for (const emp of employees) {
    await prisma.leaveBalance.upsert({
      where: { employeeId_year: { employeeId: emp.id, year } },
      update: { entitlementDays: quota },
      create: { employeeId: emp.id, year, entitlementDays: quota },
    });
  }
  // Future-year rows already seeded (e.g. next year's balance) follow too.
  await prisma.leaveBalance.updateMany({
    where: { year: { gte: year } },
    data: { entitlementDays: quota },
  });
  return { quota, employees: employees.length, year };
}
