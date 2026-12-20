import { z } from 'zod';
import { PayrollStatus } from './enums.js';
import { Sen } from './money.js';

/** Overtime is tracked in hours to one decimal, e.g. 12.5. */
export const OvertimeHours = z.number().min(0).max(744).multipleOf(0.5);

export const PayrollLine = z.object({
  employeeId: z.uuid(),
  fullName: z.string(),
  roleLabel: z.string(),
  baseSalarySen: Sen,
  overtimeHours: OvertimeHours,
  commissionSen: Sen,
  deductionsSen: Sen,
  netPaySen: Sen,
  grossPaySen: Sen,
  epfEmployeeSen: Sen,
  epfEmployerSen: Sen,
  socsoEmployeeSen: Sen,
  socsoEmployerSen: Sen,
  eisEmployeeSen: Sen,
  eisEmployerSen: Sen,
  pcbSen: Sen,
  /** Set when the line needs a human look before approval. */
  anomaly: z.string().nullable(),
});
export type PayrollLine = z.infer<typeof PayrollLine>;

/** net = base + commission - deductions. Overtime is paid on top by policy. */
export function computeNetPay(line: {
  baseSalarySen: number;
  overtimeHours: number;
  commissionSen: number;
  deductionsSen: number;
  hourlyRateSen: number;
}): number {
  const overtimeSen = Math.round(line.overtimeHours * line.hourlyRateSen);
  return line.baseSalarySen + overtimeSen + line.commissionSen - line.deductionsSen;
}

export const PayrollRun = z.object({
  id: z.uuid(),
  periodYear: z.int().min(2000).max(2100),
  periodMonth: z.int().min(1).max(12),
  status: PayrollStatus,
  totalNetPaySen: Sen,
  totalCommissionSen: Sen,
  totalDeductionsSen: Sen,
  employeeCount: z.int().nonnegative(),
  anomalyCount: z.int().nonnegative(),
});
export type PayrollRun = z.infer<typeof PayrollRun>;

export const PayrollPeriodQuery = z
  .object({
    year: z.coerce.number().int().min(2000).max(2100),
    month: z.coerce.number().int().min(1).max(12),
  })
  .strict();
export type PayrollPeriodQuery = z.infer<typeof PayrollPeriodQuery>;

/** A computed payroll for one period, before or after it is saved as a run. */
export const PayrollPreview = z.object({
  periodYear: z.int().min(2000).max(2100),
  periodMonth: z.int().min(1).max(12),
  lines: z.array(PayrollLine),
  totalNetPaySen: Sen,
  totalCommissionSen: Sen,
  totalDeductionsSen: Sen,
  employeeCount: z.int().nonnegative(),
  anomalyCount: z.int().nonnegative(),
});
export type PayrollPreview = z.infer<typeof PayrollPreview>;

/** What an admin may adjust on a line before the run is submitted. */
export const PayrollLineInput = z
  .object({
    overtimeHours: OvertimeHours,
    deductionsSen: Sen,
  })
  .strict();
export type PayrollLineInput = z.infer<typeof PayrollLineInput>;

export const PayrollRunDetail = PayrollRun.extend({
  lines: z.array(PayrollLine),
});
export type PayrollRunDetail = z.infer<typeof PayrollRunDetail>;

export const Payslip = z.object({
  runId: z.uuid(),
  periodYear: z.int().min(2000).max(2100),
  periodMonth: z.int().min(1).max(12),
  status: PayrollStatus,
  employeeId: z.uuid(),
  fullName: z.string(),
  roleLabel: z.string(),
  baseSalarySen: Sen,
  overtimeHours: OvertimeHours,
  commissionSen: Sen,
  deductionsSen: Sen,
  netPaySen: Sen,
  grossPaySen: Sen,
  epfEmployeeSen: Sen,
  epfEmployerSen: Sen,
  socsoEmployeeSen: Sen,
  socsoEmployerSen: Sen,
  eisEmployeeSen: Sen,
  eisEmployerSen: Sen,
  pcbSen: Sen,
});
export type Payslip = z.infer<typeof Payslip>;

export const StatutoryLine = z.object({
  employeeId: z.uuid(),
  fullName: z.string(),
  roleLabel: z.string(),
  grossPaySen: Sen,
  epfEmployeeSen: Sen,
  epfEmployerSen: Sen,
  socsoEmployeeSen: Sen,
  socsoEmployerSen: Sen,
  eisEmployeeSen: Sen,
  eisEmployerSen: Sen,
  pcbSen: Sen,
  netPaySen: Sen,
});
export type StatutoryLine = z.infer<typeof StatutoryLine>;

export const StatutoryReport = z.object({
  periodYear: z.int().min(2000).max(2100),
  periodMonth: z.int().min(1).max(12),
  lines: z.array(StatutoryLine),
  totals: z.object({
    grossPaySen: Sen,
    epfEmployeeSen: Sen,
    epfEmployerSen: Sen,
    socsoEmployeeSen: Sen,
    socsoEmployerSen: Sen,
    eisEmployeeSen: Sen,
    eisEmployerSen: Sen,
    pcbSen: Sen,
    netPaySen: Sen,
  }),
  note: z.string(),
});
export type StatutoryReport = z.infer<typeof StatutoryReport>;

export const PayslipList = z.object({ items: z.array(Payslip) });
export type PayslipList = z.infer<typeof PayslipList>;
