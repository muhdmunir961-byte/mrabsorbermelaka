import { z } from 'zod';
import { BranchCode } from './enums.js';
import { Sen } from './money.js';

/** -------- Jobs, customers and vehicles -------- */

export const JobCreateInput = z
  .object({
    branchCode: BranchCode,
    plateNumber: z.string().trim().min(2).max(16),
    vehicleModel: z.string().trim().min(1).max(80),
    customerName: z.string().trim().min(1).max(120),
    customerPhone: z.string().trim().max(30).optional(),
    serviceTypeId: z.uuid(),
    assigneeId: z.uuid().nullable().optional(),
    priceSen: Sen.default(0),
    estimatedMinutes: z.int().positive().max(1440).optional(),
    commissionSen: Sen.optional(),
    priority: z.enum(['NORMAL', 'URGENT']).default('NORMAL'),
    notes: z.string().trim().max(500).optional(),
    bay: z.string().trim().max(40).optional(),
  })
  .strict();
export type JobCreateInput = z.infer<typeof JobCreateInput>;

export const JobAssignInput = z
  .object({
    assigneeId: z.uuid().nullable(),
    bay: z.string().trim().max(40).nullable().optional(),
  })
  .strict();
export type JobAssignInput = z.infer<typeof JobAssignInput>;

export const ServiceTypeItem = z.object({
  id: z.uuid(),
  name: z.string(),
  defaultMinutes: z.int().positive(),
  defaultCommissionSen: Sen,
});
export type ServiceTypeItem = z.infer<typeof ServiceTypeItem>;

export const AppointmentInput = z
  .object({
    branchCode: BranchCode,
    customerName: z.string().trim().min(1).max(120),
    phone: z.string().trim().max(30).optional(),
    plateNumber: z.string().trim().min(2).max(16),
    vehicleModel: z.string().trim().min(1).max(80),
    serviceName: z.string().trim().min(1).max(120),
    scheduledAt: z.iso.datetime({ offset: true }),
    bay: z.string().trim().max(40).optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .strict();
export type AppointmentInput = z.infer<typeof AppointmentInput>;

export const AppointmentStatusInput = z
  .object({
    status: z.enum(['BOOKED', 'ARRIVED', 'IN_PROGRESS', 'DONE', 'NO_SHOW', 'CANCELLED']),
  })
  .strict();
export type AppointmentStatusInput = z.infer<typeof AppointmentStatusInput>;

/** -------- Inventory, stock and purchase orders -------- */

export const InventoryItemInput = z
  .object({
    sku: z.string().trim().min(2).max(40),
    name: z.string().trim().min(2).max(120),
    unit: z.string().trim().min(1).max(20).default('set'),
    minLevel: z.int().nonnegative().default(0),
    opening: z.record(z.string(), z.int().nonnegative()).optional(),
    imageData: z.string().max(1_500_000).optional(),
    batchNo: z.string().trim().max(60).optional(),
    seriesNo: z.string().trim().max(60).optional(),
    stockDate: z.string().trim().max(20).optional(),
    priceSen: Sen.optional(),
    vehiclePlate: z.string().trim().max(20).optional(),
    partPosition: z.string().trim().max(20).optional(),
    supplierName: z.string().trim().max(120).optional(),
    serviceName: z.string().trim().max(120).optional(),
    /** Purchase cost per unit in sen (for stock value). */
    costSen: Sen.optional(),
    /** Shelf / bin location label. */
    location: z.string().trim().max(60).optional(),
    /** Free-form extra part details (dimensions, material, OEM number...). */
    details: z.string().trim().max(600).optional(),
  })
  .strict();
export type InventoryItemInput = z.infer<typeof InventoryItemInput>;

export const StockMovementInput = z
  .object({
    branchCode: BranchCode,
    delta: z.int().min(-100_000).max(100_000),
    reason: z.enum(['USE', 'RECEIVE', 'ADJUST', 'TRANSFER_IN', 'TRANSFER_OUT', 'COUNT']),
    note: z.string().trim().max(300).optional(),
    jobId: z.uuid().optional(),
  })
  .strict()
  .refine((value) => value.delta !== 0, { message: 'Delta cannot be zero', path: ['delta'] });
export type StockMovementInput = z.infer<typeof StockMovementInput>;

export const PurchaseOrderLineInput = z
  .object({
    itemId: z.uuid(),
    quantity: z.int().positive().max(100_000),
    unitCostSen: Sen,
  })
  .strict();

export const PurchaseOrderInput = z
  .object({
    branchCode: BranchCode,
    supplierName: z.string().trim().min(2).max(120),
    notes: z.string().trim().max(500).optional(),
    lines: z.array(PurchaseOrderLineInput).min(1).max(100),
  })
  .strict();
export type PurchaseOrderInput = z.infer<typeof PurchaseOrderInput>;

/** -------- Customer ratings -------- */

export const RatingTokenInput = z
  .object({
    expiresInDays: z.int().min(1).max(30).default(7),
  })
  .strict();
export type RatingTokenInput = z.infer<typeof RatingTokenInput>;

export const RatingSubmitInput = z
  .object({
    overallScore: z.int().min(1).max(5),
    mechanicScore: z.int().min(1).max(5),
    timeScore: z.int().min(1).max(5),
    cleanlinessScore: z.int().min(1).max(5),
    valueScore: z.int().min(1).max(5),
    comment: z.string().trim().max(1000).optional(),
    customerName: z.string().trim().max(120).optional(),
    phone: z.string().trim().max(30).optional(),
    photoData: z.string().max(1_500_000).optional(),
  })
  .strict();
export type RatingSubmitInput = z.infer<typeof RatingSubmitInput>;

export const RatingFollowUpInput = z
  .object({
    note: z.string().trim().max(500).optional(),
  })
  .strict();
export type RatingFollowUpInput = z.infer<typeof RatingFollowUpInput>;

/** -------- Settings -------- */

export const SettingInput = z
  .object({
    // Company details can be long (address, insurance notes); keep a sane cap.
    value: z.string().max(20000),
  })
  .strict();
export type SettingInput = z.infer<typeof SettingInput>;

/** -------- Passkeys / WebAuthn (Face ID / fingerprint) -------- */

export const PasskeyRegisterVerifyInput = z
  .object({
    response: z.unknown(),
    deviceName: z.string().trim().max(80).optional(),
  })
  .strict();
export const PasskeyAuthVerifyInput = z
  .object({
    response: z.unknown(),
  })
  .strict();

export const JobUpdateInput = z
  .object({
    plateNumber: z.string().trim().min(2).max(16).optional(),
    vehicleModel: z.string().trim().min(1).max(80).optional(),
    customerName: z.string().trim().min(1).max(120).optional(),
    customerPhone: z.string().trim().max(30).nullable().optional(),
    serviceTypeId: z.uuid().optional(),
    assigneeId: z.uuid().nullable().optional(),
    priceSen: Sen.optional(),
    estimatedMinutes: z.int().positive().max(1440).optional(),
    commissionSen: Sen.optional(),
    priority: z.enum(['NORMAL', 'URGENT']).optional(),
    notes: z.string().trim().max(500).nullable().optional(),
    bay: z.string().trim().max(40).nullable().optional(),
  })
  .strict();
export type JobUpdateInput = z.infer<typeof JobUpdateInput>;

export const InventoryItemUpdateInput = z
  .object({
    sku: z.string().trim().min(2).max(40).optional(),
    name: z.string().trim().min(2).max(120).optional(),
    unit: z.string().trim().min(1).max(20).optional(),
    minLevel: z.int().nonnegative().optional(),
    imageData: z.string().max(1_500_000).nullable().optional(),
    batchNo: z.string().trim().max(60).nullable().optional(),
    seriesNo: z.string().trim().max(60).nullable().optional(),
    stockDate: z.string().trim().max(20).nullable().optional(),
    priceSen: Sen.optional(),
    vehiclePlate: z.string().trim().max(20).nullable().optional(),
    partPosition: z.string().trim().max(20).nullable().optional(),
    supplierName: z.string().trim().max(120).nullable().optional(),
    serviceName: z.string().trim().max(120).nullable().optional(),
    costSen: Sen.optional(),
    location: z.string().trim().max(60).nullable().optional(),
    details: z.string().trim().max(600).nullable().optional(),
  })
  .strict();
export type InventoryItemUpdateInput = z.infer<typeof InventoryItemUpdateInput>;

export const AppointmentUpdateInput = z
  .object({
    customerName: z.string().trim().min(1).max(120).optional(),
    phone: z.string().trim().max(30).nullable().optional(),
    plateNumber: z.string().trim().min(2).max(16).optional(),
    vehicleModel: z.string().trim().min(1).max(80).optional(),
    serviceName: z.string().trim().min(1).max(120).optional(),
    scheduledAt: z.iso.datetime({ offset: true }).optional(),
    status: z.enum(['BOOKED', 'ARRIVED', 'IN_PROGRESS', 'DONE', 'NO_SHOW', 'CANCELLED']).optional(),
    bay: z.string().trim().max(40).nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
export type AppointmentUpdateInput = z.infer<typeof AppointmentUpdateInput>;

export const EmployeeAdminUpdateInput = z
  .object({
    fullName: z.string().trim().min(3).max(120).optional(),
    phone: z.string().trim().max(30).optional(),
    email: z.email().max(254).nullable().optional(),
    role: z.enum(['STAFF', 'FOREMAN', 'ADMIN_HR', 'OWNER', 'PRODUCER']).optional(),
    branchCode: BranchCode.optional(),
    status: z.enum(['ACTIVE', 'INVITED', 'SUSPENDED', 'TERMINATED']).optional(),
    leaveEntitlementDays: z.number().int().min(0).max(120).optional(),
  })
  .strict();
export type EmployeeAdminUpdateInput = z.infer<typeof EmployeeAdminUpdateInput>;
