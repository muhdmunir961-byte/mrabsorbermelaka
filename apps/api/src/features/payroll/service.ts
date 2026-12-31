import { PayrollStatus, computeNetPay } from '@mr/shared';
import type { PayrollLine, PayrollLineInput, PayrollPreview, PayrollRunDetail } from '@mr/shared';
import type { SessionUser } from '../../auth/session.js';
import { decryptSen } from '../../crypto/field.js';
import { conflict, forbidden, notFound } from '../../errors.js';
import { payrollRepository as repo } from './repository.js';
import { recordAudit } from '../audit/service.js';
import { notifyEmployees } from '../notifications/service.js';

const ROLE_LABEL: Record<string, string> = {
  STAFF: 'Staff',
  ADMIN_HR: 'Admin / HR',
  OWNER: 'Owner',
  PRODUCER: 'Producer',
};

/**
 * Statutory contributions (Peninsular Malaysia, employee + employer), in sen.
 * KWSP 11%/13% of wages; PERKESO ~0.5%/1.75%; EIS 0.2%/0.2%; PCB simple 5% above RM3,000.
 * These are estimates and must be confirmed against current official schedules.
 */
export function statutoryFor(grossPaySen: number) {
  const epfEmployeeSen = Math.round(grossPaySen * 0.11);
  const epfEmployerSen = Math.round(grossPaySen * 0.13);
  const socsoEmployeeSen = Math.round(grossPaySen * 0.005);
  const socsoEmployerSen = Math.round(grossPaySen * 0.0175);
  const eisEmployeeSen = Math.round(grossPaySen * 0.002);
  const eisEmployerSen = Math.round(grossPaySen * 0.002);
  const pcbSen = grossPaySen > 300_000 ? Math.round((grossPaySen - 300_000) * 0.05) : 0;
  return {
    epfEmployeeSen,
    epfEmployerSen,
    socsoEmployeeSen,
    socsoEmployerSen,
    eisEmployeeSen,
    eisEmployerSen,
    pcbSen,
  };
}

/** First instant of the month and of the next one, in UTC. */
function periodBounds(year: number, month: number): { from: Date; to: Date } {
  return {
    from: new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0)),
    to: new Date(Date.UTC(year, month, 1, 0, 0, 0, 0)),
  };
}

function anomalyFor(line: { netPaySen: number; overtimeHours: number }): string | null {
  if (line.netPaySen < 0) return 'Negative net pay';
  if (line.overtimeHours > 120) return 'Overtime over 120 hours';
  return null;
}

interface LineMeta {
  fullName: string;
  role: string;
}

function toPayrollLine(
  row: {
    employeeId: string;
    baseSalarySen: number;
    overtimeHours: unknown;
    commissionSen: number;
    deductionsSen: number;
    netPaySen: number;
    grossPaySen?: number;
    epfEmployeeSen?: number;
    epfEmployerSen?: number;
    socsoEmployeeSen?: number;
    socsoEmployerSen?: number;
    eisEmployeeSen?: number;
    eisEmployerSen?: number;
    pcbSen?: number;
    anomaly: string | null;
  },
  meta: LineMeta,
): PayrollLine {
  const gross = row.grossPaySen ?? row.baseSalarySen + row.commissionSen;
  const stat = statutoryFor(gross);
  return {
    employeeId: row.employeeId,
    fullName: meta.fullName,
    roleLabel: ROLE_LABEL[meta.role] ?? meta.role,
    baseSalarySen: row.baseSalarySen,
    overtimeHours: Number(row.overtimeHours),
    commissionSen: row.commissionSen,
    deductionsSen: row.deductionsSen,
    netPaySen: row.netPaySen,
    grossPaySen: gross,
    epfEmployeeSen: row.epfEmployeeSen ?? stat.epfEmployeeSen,
    epfEmployerSen: row.epfEmployerSen ?? stat.epfEmployerSen,
    socsoEmployeeSen: row.socsoEmployeeSen ?? stat.socsoEmployeeSen,
    socsoEmployerSen: row.socsoEmployerSen ?? stat.socsoEmployerSen,
    eisEmployeeSen: row.eisEmployeeSen ?? stat.eisEmployeeSen,
    eisEmployerSen: row.eisEmployerSen ?? stat.eisEmployerSen,
    pcbSen: row.pcbSen ?? stat.pcbSen,
    anomaly: row.anomaly,
  };
}

function totalsOf(lines: PayrollLine[]) {
  return {
    totalNetPaySen: lines.reduce((sum, line) => sum + line.netPaySen, 0),
    totalCommissionSen: lines.reduce((sum, line) => sum + line.commissionSen, 0),
    totalDeductionsSen: lines.reduce((sum, line) => sum + line.deductionsSen, 0),
    employeeCount: lines.length,
    anomalyCount: lines.filter((line) => line.anomaly !== null).length,
  };
}

/**
 * Computes the month's payroll from stored data: decrypted base salary plus the
 * commission on jobs actually completed inside the period. Overtime and
 * deductions start at zero and are entered by an admin before approval.
 */
export async function buildPreview(year: number, month: number): Promise<PayrollPreview> {
  const { from, to } = periodBounds(year, month);
  const [employees, commission] = await Promise.all([
    repo.listEmployees(),
    repo.commissionByEmployee(from, to),
  ]);

  const lines: PayrollLine[] = employees.map((employee) => {
    // A roster row may have a placeholder that is not a valid ciphertext yet.
    // Treat it as unpaid (0) instead of failing the whole payroll with a 500.
    const safeDecrypt = (stored: string | null | undefined, label: string) => {
      if (!stored || stored.length < 8) return 0;
      try {
        return decryptSen(stored);
      } catch {
        console.warn(`payroll: ${label} could not be read for ${employee.id}, using 0`);
        return 0;
      }
    };
    const baseSalarySen = safeDecrypt(employee.baseSalaryEnc, 'baseSalaryEnc');
    const hourlyRateSen = safeDecrypt(employee.hourlyRateEnc, 'hourlyRateEnc');
    const commissionSen = commission.get(employee.id) ?? 0;
    const overtimeHours = 0;
    const deductionsSen = 0;
    const grossBeforeStat = computeNetPay({
      baseSalarySen,
      overtimeHours,
      commissionSen,
      deductionsSen,
      hourlyRateSen,
    });
    const grossPaySen = baseSalarySen + commissionSen;
    const stat = statutoryFor(grossPaySen);
    const netPaySen =
      grossBeforeStat -
      stat.epfEmployeeSen -
      stat.socsoEmployeeSen -
      stat.eisEmployeeSen -
      stat.pcbSen;

    return {
      employeeId: employee.id,
      fullName: employee.fullName,
      roleLabel: ROLE_LABEL[employee.role] ?? employee.role,
      baseSalarySen,
      overtimeHours,
      commissionSen,
      deductionsSen,
      netPaySen,
      grossPaySen,
      ...stat,
      anomaly: anomalyFor({ netPaySen, overtimeHours }),
    };
  });

  return { periodYear: year, periodMonth: month, lines, ...totalsOf(lines) };
}

type RunRow = NonNullable<Awaited<ReturnType<typeof repo.findRunById>>>;

function toRunDetail(run: RunRow): PayrollRunDetail {
  const lines = run.lines.map((row) =>
    toPayrollLine(row, { fullName: row.employee.fullName, role: row.employee.role }),
  );
  return {
    id: run.id,
    periodYear: run.periodYear,
    periodMonth: run.periodMonth,
    status: PayrollStatus.parse(run.status),
    ...totalsOf(lines),
    lines,
  };
}

export async function createRun(year: number, month: number): Promise<PayrollRunDetail> {
  const existing = await repo.findRunByPeriod(year, month);
  if (existing) throw conflict('A payroll run already exists for that period');

  const preview = await buildPreview(year, month);
  if (preview.lines.length === 0) throw conflict('There are no active employees to pay');

  const run = await repo.createRun(
    year,
    month,
    preview.lines.map((line) => ({
      employeeId: line.employeeId,
      baseSalarySen: line.baseSalarySen,
      overtimeHours: line.overtimeHours,
      commissionSen: line.commissionSen,
      deductionsSen: line.deductionsSen,
      netPaySen: line.netPaySen,
      grossPaySen: line.grossPaySen,
      epfEmployeeSen: line.epfEmployeeSen,
      epfEmployerSen: line.epfEmployerSen,
      socsoEmployeeSen: line.socsoEmployeeSen,
      socsoEmployerSen: line.socsoEmployerSen,
      eisEmployeeSen: line.eisEmployeeSen,
      eisEmployerSen: line.eisEmployerSen,
      pcbSen: line.pcbSen,
      anomaly: line.anomaly,
    })),
  );

  return toRunDetail(run);
}

export async function getRun(id: string): Promise<PayrollRunDetail> {
  const run = await repo.findRunById(id);
  if (!run) throw notFound('That payroll run does not exist');
  return toRunDetail(run);
}

export async function updateLine(lineId: string, input: PayrollLineInput): Promise<PayrollLine> {
  const line = await repo.findLine(lineId);
  if (!line) throw notFound('That payroll line does not exist');
  if (line.run.status !== 'DRAFT') throw conflict('Only a draft run can be edited');

  const hourlyRateSen = decryptSen(line.employee.hourlyRateEnc);
  const overtimeSen = Math.round(input.overtimeHours * hourlyRateSen);
  const grossPaySen = line.baseSalarySen + overtimeSen + line.commissionSen;
  const stat = statutoryFor(grossPaySen);
  const netPaySen =
    computeNetPay({
      baseSalarySen: line.baseSalarySen,
      overtimeHours: input.overtimeHours,
      commissionSen: line.commissionSen,
      deductionsSen: input.deductionsSen,
      hourlyRateSen,
    }) -
    stat.epfEmployeeSen -
    stat.socsoEmployeeSen -
    stat.eisEmployeeSen -
    stat.pcbSen;
  const updated = await repo.updateLine(lineId, {
    overtimeHours: input.overtimeHours,
    deductionsSen: input.deductionsSen,
    netPaySen,
    grossPaySen,
    ...stat,
    anomaly: anomalyFor({ netPaySen, overtimeHours: input.overtimeHours }),
  });

  return toPayrollLine(updated, {
    fullName: line.employee.fullName,
    role: line.employee.role,
  });
}

export async function submitRun(id: string): Promise<PayrollRunDetail> {
  const run = await repo.findRunById(id);
  if (!run) throw notFound('That payroll run does not exist');
  if (run.status !== 'DRAFT') throw conflict('Only a draft run can be submitted');

  const detail = toRunDetail(run);
  if (detail.anomalyCount > 0) {
    throw conflict(`Resolve the ${detail.anomalyCount} anomalies before submitting for approval`);
  }

  return toRunDetail(await repo.setStatus(id, 'PENDING_APPROVAL'));
}

export async function approveRun(user: SessionUser, id: string): Promise<PayrollRunDetail> {
  if (user.role !== 'OWNER' && user.role !== 'PRODUCER')
    throw forbidden('Only the owner or producer can approve payroll');

  const run = await repo.findRunById(id);
  if (!run) throw notFound('That payroll run does not exist');
  if (run.status !== 'PENDING_APPROVAL') {
    throw conflict('Only a submitted run can be approved');
  }

  const approved = toRunDetail(await repo.setStatus(id, 'APPROVED', user.employeeId));
  await recordAudit({
    actor: user,
    action: 'PAYROLL_APPROVED',
    entityType: 'PayrollRun',
    entityId: id,
    metadata: { periodYear: approved.periodYear, periodMonth: approved.periodMonth },
  });
  return approved;
}

export async function myPayslips(user: SessionUser) {
  const rows = await repo.listLinesForEmployee(user.employeeId);
  return rows.map((row) => ({
    runId: row.runId,
    periodYear: row.run.periodYear,
    periodMonth: row.run.periodMonth,
    status: PayrollStatus.parse(row.run.status),
    employeeId: row.employeeId,
    fullName: row.employee.fullName,
    roleLabel: ROLE_LABEL[row.employee.role] ?? row.employee.role,
    baseSalarySen: row.baseSalarySen,
    overtimeHours: Number(row.overtimeHours),
    commissionSen: row.commissionSen,
    deductionsSen: row.deductionsSen,
    netPaySen: row.netPaySen,
    grossPaySen: row.grossPaySen,
    epfEmployeeSen: row.epfEmployeeSen,
    epfEmployerSen: row.epfEmployerSen,
    socsoEmployeeSen: row.socsoEmployeeSen,
    socsoEmployerSen: row.socsoEmployerSen,
    eisEmployeeSen: row.eisEmployeeSen,
    eisEmployerSen: row.eisEmployerSen,
    pcbSen: row.pcbSen,
  }));
}

export async function markRunPaid(user: SessionUser, id: string): Promise<PayrollRunDetail> {
  if (user.role !== 'OWNER' && user.role !== 'PRODUCER')
    throw forbidden('Only the owner or producer can mark payroll as paid');
  const run = await repo.findRunById(id);
  if (!run) throw notFound('That payroll run does not exist');
  if (run.status !== 'APPROVED') throw conflict('Only an approved run can be marked paid');
  const paid = toRunDetail(await repo.setStatus(id, 'PAID'));
  await recordAudit({
    actor: user,
    action: 'PAYROLL_PAID',
    entityType: 'PayrollRun',
    entityId: id,
    metadata: { periodYear: paid.periodYear, periodMonth: paid.periodMonth },
  });
  await notifyEmployees(
    paid.lines.map((line) => line.employeeId),
    {
      kind: 'PAYROLL_PAID',
      title: 'Payroll paid',
      body: `Your ${paid.periodMonth}/${paid.periodYear} payslip is now available.`,
    },
  );
  return paid;
}

export async function statutoryReport(year: number, month: number) {
  const preview = await buildPreview(year, month);
  const lines = preview.lines.map((line) => ({
    employeeId: line.employeeId,
    fullName: line.fullName,
    roleLabel: line.roleLabel,
    grossPaySen: line.grossPaySen,
    epfEmployeeSen: line.epfEmployeeSen,
    epfEmployerSen: line.epfEmployerSen,
    socsoEmployeeSen: line.socsoEmployeeSen,
    socsoEmployerSen: line.socsoEmployerSen,
    eisEmployeeSen: line.eisEmployeeSen,
    eisEmployerSen: line.eisEmployerSen,
    pcbSen: line.pcbSen,
    netPaySen: line.netPaySen,
  }));
  const totals = lines.reduce(
    (acc, line) => ({
      grossPaySen: acc.grossPaySen + line.grossPaySen,
      epfEmployeeSen: acc.epfEmployeeSen + line.epfEmployeeSen,
      epfEmployerSen: acc.epfEmployerSen + line.epfEmployerSen,
      socsoEmployeeSen: acc.socsoEmployeeSen + line.socsoEmployeeSen,
      socsoEmployerSen: acc.socsoEmployerSen + line.socsoEmployerSen,
      eisEmployeeSen: acc.eisEmployeeSen + line.eisEmployeeSen,
      eisEmployerSen: acc.eisEmployerSen + line.eisEmployerSen,
      pcbSen: acc.pcbSen + line.pcbSen,
      netPaySen: acc.netPaySen + line.netPaySen,
    }),
    {
      grossPaySen: 0,
      epfEmployeeSen: 0,
      epfEmployerSen: 0,
      socsoEmployeeSen: 0,
      socsoEmployerSen: 0,
      eisEmployeeSen: 0,
      eisEmployerSen: 0,
      pcbSen: 0,
      netPaySen: 0,
    },
  );
  return {
    periodYear: year,
    periodMonth: month,
    lines,
    totals,
    note: 'Estimated contributions: EPF 11% employee / 13% employer, SOCSO 0.5% / 1.75%, EIS 0.2% / 0.2%, PCB 5% above RM3,000. Confirm official rates with your accountant before paying.',
  };
}
