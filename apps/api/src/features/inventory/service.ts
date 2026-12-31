import type {
  InventoryItemInput,
  InventoryItemUpdateInput,
  PurchaseOrderInput,
  StockMovementInput,
} from '@mr/shared';
import type { SessionUser } from '../../auth/session.js';
import { branchScope } from '../../auth/guard.js';
import { prisma } from '../../db.js';
import { randomBytes } from 'node:crypto';
import { conflict, forbidden, notFound, validationFailed } from '../../errors.js';
import { recordAudit } from '../audit/service.js';
import { notifyEmployees } from '../notifications/service.js';
import { sendTelegramText } from '../telegram/service.js';

const MANAGER_ROLES: readonly string[] = ['FOREMAN', 'ADMIN_HR', 'OWNER', 'PRODUCER'];
const ADMIN_APPROVE_ROLES: readonly string[] = ['ADMIN_HR', 'OWNER', 'PRODUCER'];

function assertManager(user: SessionUser) {
  if (!MANAGER_ROLES.includes(user.role)) throw forbidden('Inventory access requires a manager role or above');
}

async function branchByCode(code: string) {
  const branch = await prisma.branch.findUnique({ where: { code } });
  if (!branch) throw notFound('Branch not found');
  return branch;
}

export async function listInventory() {
  const [items, branches, levels] = await Promise.all([
    prisma.inventoryItem.findMany({ orderBy: { name: 'asc' } }),
    prisma.branch.findMany({
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true },
    }),
    prisma.stockLevel.findMany(),
  ]);
  const levelMap = new Map(levels.map((row) => [`${row.itemId}:${row.branchId}`, row.quantity]));
  return {
    branches: branches.map((b) => ({ id: b.id, code: b.code, name: b.name })),
    items: items.map((item) => {
      const byBranch = branches.map((b) => ({
        branchCode: b.code,
        quantity: levelMap.get(`${item.id}:${b.id}`) ?? 0,
      }));
      const total = byBranch.reduce((sum, row) => sum + row.quantity, 0);
      return {
        id: item.id,
        sku: item.sku,
        name: item.name,
        unit: item.unit,
        minLevel: item.minLevel,
        imageData: item.imageData,
        batchNo: item.batchNo,
        seriesNo: item.seriesNo,
        stockDate: item.stockDate,
        priceSen: item.priceSen,
        qrToken: item.qrToken,
        vehiclePlate: item.vehiclePlate,
        partPosition: item.partPosition,
        supplierName: item.supplierName,
        serviceName: item.serviceName,
        costSen: item.costSen,
        location: item.location,
        details: item.details,
        totalQuantity: total,
        low: total <= item.minLevel,
        stockValueSen: total * item.costSen,
        unitCostSen: item.costSen,
        levels: byBranch,
      };
    }),
  };
}

export async function createInventoryItem(user: SessionUser, input: InventoryItemInput) {
  assertManager(user);
  const existing = await prisma.inventoryItem.findUnique({ where: { sku: input.sku } });
  if (existing) throw conflict('This SKU already exists');

  const branches = await prisma.branch.findMany({ select: { id: true, code: true } });
  const codeToId = new Map(branches.map((b) => [b.code, b.id]));
  const item = await prisma.inventoryItem.create({
    data: {
      sku: input.sku,
      name: input.name,
      unit: input.unit,
      minLevel: input.minLevel,
      imageData: input.imageData ?? null,
      batchNo: input.batchNo ?? null,
      seriesNo: input.seriesNo ?? null,
      stockDate: input.stockDate ?? new Date().toISOString().slice(0, 10),
      priceSen: input.priceSen ?? 0,
      vehiclePlate: input.vehiclePlate ?? null,
      partPosition: input.partPosition ?? null,
      supplierName: input.supplierName ?? null,
      serviceName: input.serviceName ?? null,
      costSen: input.costSen ?? 0,
      location: input.location ?? null,
      details: input.details ?? null,
      qrToken: `MRST-${randomBytes(8).toString('hex').toUpperCase()}`,
      levels: {
        create: branches.map((b) => ({
          branchId: b.id,
          quantity: input.opening?.[b.code] ?? 0,
        })),
      },
    },
  });
  await recordAudit({
    actor: user,
    action: 'INVENTORY_ITEM_CREATED',
    entityType: 'InventoryItem',
    entityId: item.id,
    metadata: {
      sku: item.sku,
      opening: input.opening ?? {},
      partPosition: item.partPosition,
      serviceName: item.serviceName,
    },
  });
  return { ...item, branches: codeToId.size };
}

export async function recordStockMovement(
  user: SessionUser,
  itemId: string,
  input: StockMovementInput,
) {
  assertManager(user);
  const [item, branch] = await Promise.all([
    prisma.inventoryItem.findUnique({ where: { id: itemId } }),
    branchByCode(input.branchCode),
  ]);
  if (!item) throw notFound('Inventory item not found');
  return applyStockMovement(user, item, branch, input);
}

/** One low-stock alert per item/branch per 12 hours, in-app + Telegram. */
async function alertLowStock(
  itemId: string,
  itemName: string,
  unit: string,
  minLevel: number,
  branchCode: string,
  remaining: number,
) {
  const title = `Low stock: ${itemName} (${branchCode})`;
  const since = new Date(Date.now() - 12 * 3600_000);
  const exists = await prisma.notification.findFirst({
    where: { kind: 'ABSO_STOCK_LOW', title, createdAt: { gte: since } },
    select: { id: true },
  });
  if (exists) return;
  const owners = await prisma.employee.findMany({
    where: { status: 'ACTIVE', role: { in: ['OWNER', 'PRODUCER', 'FOREMAN'] } },
    select: { id: true },
  });
  const body = `Remaining ${remaining} ${unit}, minimum ${minLevel}. Item ${itemId}.`;
  await notifyEmployees(
    owners.map((o) => o.id),
    { kind: 'ABSO_STOCK_LOW', title, body },
  );
  await sendTelegramText(`⚠️ ${title}\n${body}`);
}

/** Reverses a stock-out movement (one scan / checkout) within the branch. */
export async function reverseStockMovement(user: SessionUser, movementId: string) {
  assertManager(user);
  const movement = await prisma.stockMovement.findUnique({
    where: { id: movementId },
    include: { item: { select: { id: true, name: true, unit: true } }, branch: true },
  });
  if (!movement) throw notFound('Stock record not found');
  if (movement.delta >= 0) throw conflict('Only stock-out records can be reversed');
  if (movement.reversedAt) throw conflict('This record has already been reversed');

  const qty = Math.abs(movement.delta);
  const created = await prisma.$transaction(async (tx) => {
    const marked = await tx.stockMovement.updateMany({
      where: { id: movement.id, reversedAt: null },
      data: { reversedAt: new Date() },
    });
    if (marked.count === 0) throw conflict('This record has already been reversed');
    const level = await tx.stockLevel.findUnique({
      where: { itemId_branchId: { itemId: movement.itemId, branchId: movement.branchId } },
    });
    const next = (level?.quantity ?? 0) + qty;
    await tx.stockLevel.upsert({
      where: { itemId_branchId: { itemId: movement.itemId, branchId: movement.branchId } },
      update: { quantity: next },
      create: { itemId: movement.itemId, branchId: movement.branchId, quantity: next },
    });
    return tx.stockMovement.create({
      data: {
        itemId: movement.itemId,
        branchId: movement.branchId,
        delta: qty,
        reason: 'ADJUST',
        note: `Reverse scan ${movement.id}`,
        jobId: movement.jobId,
        actorId: user.employeeId,
      },
    });
  });

  const level = await prisma.stockLevel.findFirst({
    where: { itemId: movement.itemId, branchId: movement.branchId },
  });
  await recordAudit({
    actor: user,
    action: 'STOCK_MOVEMENT_REVERSED',
    entityType: 'InventoryItem',
    entityId: movement.itemId,
    metadata: { reversedId: movement.id, quantity: qty, branch: movement.branch.code },
  });
  return {
    reversedId: movement.id,
    movementId: created.id,
    itemId: movement.itemId,
    itemName: movement.item.name,
    quantity: qty,
    remaining: level?.quantity ?? 0,
    branchCode: movement.branch.code,
    branchName: movement.branch.name,
    jobId: movement.jobId,
  };
}

async function applyStockMovement(
  user: SessionUser,
  item: { id: string; unit: string; name: string; minLevel: number },
  branch: { id: string; code: string },
  input: StockMovementInput,
) {
  const itemId = item.id;
  const created = await prisma.$transaction(async (tx) => {
    const level = await tx.stockLevel.findUnique({
      where: { itemId_branchId: { itemId, branchId: branch.id } },
    });
    const current = level?.quantity ?? 0;
    const next = current + input.delta;
    if (next < 0) {
      throw validationFailed(
        [{ path: 'delta', message: `Not enough stock. Current balance ${current} ${item.unit}.` }],
        'Insufficient stock',
      );
    }
    await tx.stockLevel.upsert({
      where: { itemId_branchId: { itemId, branchId: branch.id } },
      update: { quantity: next },
      create: { itemId, branchId: branch.id, quantity: next },
    });
    if (input.jobId) {
      const job = await tx.job.findUnique({
        where: { id: input.jobId },
        select: { id: true, branchId: true },
      });
      if (!job) throw notFound('Job not found');
      if (job.branchId !== branch.id) {
        throw validationFailed([
          { path: 'jobId', message: 'This job does not belong to this branch.' },
        ]);
      }
    }
    return tx.stockMovement.create({
      data: {
        itemId,
        branchId: branch.id,
        delta: input.delta,
        reason: input.reason,
        note: input.note ?? null,
        jobId: input.jobId ?? null,
        actorId: user.employeeId,
      },
    });
  });

  await recordAudit({
    actor: user,
    action: 'STOCK_MOVEMENT',
    entityType: 'InventoryItem',
    entityId: itemId,
    metadata: {
      branch: input.branchCode,
      delta: input.delta,
      reason: input.reason,
      jobId: input.jobId ?? null,
    },
  });
  if (input.delta < 0 && item.minLevel > 0) {
    const level = await prisma.stockLevel.findFirst({
      where: { itemId, branchId: branch.id },
      select: { quantity: true },
    });
    if (level && level.quantity <= item.minLevel) {
      await alertLowStock(
        item.id,
        item.name,
        item.unit,
        item.minLevel,
        branch.code,
        level.quantity,
      ).catch(() => null);
    }
  }
  return {
    id: created.id,
    itemId: created.itemId,
    branchCode: input.branchCode,
    delta: created.delta,
    reason: created.reason,
    jobId: created.jobId ?? null,
    createdAt: created.createdAt.toISOString(),
  };
}

/**
 * QR checkout: scanning an item's QR code takes one unit out of the job's
 * branch stock and books it against the car currently being worked on.
 */
export async function checkoutItemByQr(
  user: SessionUser,
  input: { qrToken: string; jobId: string; quantity?: number },
) {
  assertManager(user);
  const item = await prisma.inventoryItem.findFirst({
    where: { OR: [{ qrToken: input.qrToken.trim() }, { sku: input.qrToken.trim() }] },
  });
  if (!item) throw notFound('Stock QR not recognised');
  const job = await prisma.job.findUnique({
    where: { id: input.jobId },
    include: { branch: { select: { code: true, name: true } } },
  });
  if (!job) throw notFound('Job not found');
  const qty = Math.max(1, Math.min(input.quantity ?? 1, 100));
  const branchCode = (await prisma.branch.findUnique({ where: { id: job.branchId } }))?.code;
  if (!branchCode) throw notFound("The job's branch was not found");
  const movement = await recordStockMovement(user, item.id, {
    branchCode: branchCode as 'MELAKA_UTAMA' | 'SUNGAI_UDANG',
    delta: -qty,
    reason: 'USE',
    note: `Used on job ${job.id}`,
    jobId: job.id,
  });
  const level = await prisma.stockLevel.findFirst({
    where: { itemId: item.id, branchId: job.branchId },
  });
  return {
    itemId: item.id,
    itemName: item.name,
    sku: item.sku,
    batchNo: item.batchNo,
    quantity: qty,
    remaining: level?.quantity ?? 0,
    branchName: job.branch.name,
    jobId: job.id,
    movementId: movement.id,
  };
}

async function employeeBranchCode(user: SessionUser): Promise<string> {
  const row = await prisma.employee.findUnique({
    where: { id: user.employeeId },
    select: { branch: { select: { code: true } } },
  });
  if (!row) throw notFound('Employee not found');
  return row.branch.code;
}

export function normaliseScanToken(raw: string): string {
  const value = raw.trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      return (url.searchParams.get('t') || url.searchParams.get('token') || value).trim();
    } catch {
      return value;
    }
  }
  return value;
}

type ScanMatch = {
  item: NonNullable<Awaited<ReturnType<typeof prisma.inventoryItem.findFirst>>>;
  matchedBy: 'qr' | 'sku' | 'batch' | 'series';
};

async function matchInventoryByCode(token: string): Promise<ScanMatch> {
  const exact = await prisma.inventoryItem.findFirst({
    where: { OR: [{ qrToken: token }, { sku: token }] },
  });
  if (exact) {
    return { item: exact, matchedBy: exact.qrToken === token ? 'qr' : 'sku' };
  }
  const variants = Array.from(new Set([token, token.toUpperCase(), token.toLowerCase()]));
  for (const [field, kind] of [
    ['batchNo', 'batch'],
    ['seriesNo', 'series'],
  ] as const) {
    const rows = await prisma.inventoryItem.findMany({
      where: { [field]: { in: variants } },
      take: 3,
    });
    if (rows.length === 1 && rows[0]) return { item: rows[0], matchedBy: kind };
    if (rows.length > 1) {
      throw conflict(
        `Nombor ${kind === 'batch' ? 'batch' : 'siri'} ${token} ada pada ${rows.length} item. Scan QR pada label.`,
      );
    }
  }
  throw notFound('QR, SKU, batch or series number not recognised');
}

/**
 * Stock scan page: scanning an item QR takes one unit from the scanning
 * employee's branch stock and books it straight onto the job currently in
 * progress at that branch (no job picking needed when one job is in the bay).
 */
export async function scanStockOut(
  user: SessionUser,
  input: { qrToken: string; branchCode?: 'MELAKA_UTAMA' | 'SUNGAI_UDANG'; jobId?: string },
) {
  const scope = await branchScope(user);
  const branch = await branchByCode(
    input.branchCode ?? user.branchCode ?? (await employeeBranchCode(user)),
  );
  if (!scope.all && !scope.branchIds.includes(branch.id)) {
    throw forbidden('This branch is not your branch');
  }

  const token = normaliseScanToken(input.qrToken);
  if (!token) throw validationFailed([{ path: 'qrToken', message: 'The QR token is empty' }]);

  // Match by QR token, SKU, batch number or series number. Batch/series may
  // repeat across items, so an ambiguous code is refused instead of guessing.
  const match = await matchInventoryByCode(token);
  const item = match.item;

  const jobInclude = {
    vehicle: { select: { plateNumber: true, model: true } },
    serviceType: { select: { name: true } },
  } as const;

  let job = null;
  if (input.jobId) {
    job = await prisma.job.findUnique({ where: { id: input.jobId }, include: jobInclude });
    if (!job) throw notFound('Job not found');
    if (job.branchId !== branch.id) {
      throw validationFailed([{ path: 'jobId', message: 'That job belongs to another branch' }]);
    }
    if (job.status === 'COMPLETED' || job.status === 'CANCELLED') {
      throw conflict('This job is already completed or cancelled');
    }
  } else {
    job = await prisma.job.findFirst({
      where: { branchId: branch.id, status: 'IN_PROGRESS' },
      orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
      include: jobInclude,
    });
    if (!job) {
      throw conflict(`No job is in progress at ${branch.name}. Start a job first in Operations.`);
    }
  }

  const label =
    match.matchedBy === 'batch'
      ? `batch ${token}`
      : match.matchedBy === 'series'
        ? `siri ${token}`
        : match.matchedBy === 'sku'
          ? `SKU ${token}`
          : 'QR';
  const movement = await applyStockMovement(user, item, branch, {
    branchCode: branch.code as 'MELAKA_UTAMA' | 'SUNGAI_UDANG',
    delta: -1,
    reason: 'USE',
    note: `Scan ${label} → job ${job.vehicle.plateNumber}`,
    jobId: job.id,
  });
  const level = await prisma.stockLevel.findFirst({
    where: { itemId: item.id, branchId: branch.id },
  });
  return {
    itemId: item.id,
    itemName: item.name,
    sku: item.sku,
    batchNo: item.batchNo,
    seriesNo: item.seriesNo,
    matchedBy: match.matchedBy,
    matchedValue: token,
    unit: item.unit,
    quantity: 1,
    remaining: level?.quantity ?? 0,
    branchCode: branch.code,
    branchName: branch.name,
    jobId: job.id,
    job: {
      id: job.id,
      plateNumber: job.vehicle.plateNumber,
      vehicleModel: job.vehicle.model,
      serviceName: job.serviceType.name,
      status: job.status,
      bay: job.bay,
    },
    movementId: movement.id,
  };
}

/** Current job(s) in the bay for the scan page header. */
export async function scanContext(user: SessionUser, branchCode?: string) {
  const scope = await branchScope(user);
  const branch = await branchByCode(
    branchCode ?? user.branchCode ?? (await employeeBranchCode(user)),
  );
  if (!scope.all && !scope.branchIds.includes(branch.id)) {
    throw forbidden('This branch is not your branch');
  }
  const jobs = await prisma.job.findMany({
    where: { branchId: branch.id, status: { in: ['IN_PROGRESS', 'BLOCKED'] } },
    orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
    select: {
      id: true,
      bay: true,
      status: true,
      vehicle: { select: { plateNumber: true, model: true } },
      serviceType: { select: { name: true } },
    },
  });
  const recent = await prisma.stockMovement.findMany({
    where: {
      branchId: branch.id,
      delta: { lt: 0 },
      reversedAt: null,
      createdAt: { gte: new Date(Date.now() - 12 * 3600_000) },
    },
    orderBy: { createdAt: 'desc' },
    take: 5,
    include: { item: { select: { name: true, sku: true } } },
  });
  return {
    branch: { code: branch.code, name: branch.name },
    recent: recent.map((m) => ({
      movementId: m.id,
      itemName: m.item.name,
      sku: m.item.sku,
      quantity: Math.abs(m.delta),
      note: m.note,
      jobId: m.jobId,
      createdAt: m.createdAt.toISOString(),
    })),
    job: jobs[0]
      ? {
          id: jobs[0].id,
          plateNumber: jobs[0].vehicle.plateNumber,
          vehicleModel: jobs[0].vehicle.model,
          serviceName: jobs[0].serviceType.name,
          status: jobs[0].status,
          bay: jobs[0].bay,
        }
      : null,
    jobs: jobs.map((j) => ({
      id: j.id,
      plateNumber: j.vehicle.plateNumber,
      vehicleModel: j.vehicle.model,
      serviceName: j.serviceType.name,
      status: j.status,
      bay: j.bay,
    })),
  };
}

export async function jobStockUsage(jobId: string) {
  // Only live stock-outs count as "used on this car": a reversed (wrong-item)
  // movement stays in the ledger but no longer shows on the job.
  const rows = await prisma.stockMovement.findMany({
    where: { jobId, delta: { lt: 0 }, reversedAt: null },
    include: { item: { select: { name: true, sku: true, unit: true, batchNo: true, seriesNo: true } } },
    orderBy: { createdAt: 'desc' },
  });
  return rows.map((row) => ({
    id: row.id,
    movementId: row.id,
    itemId: row.itemId,
    name: row.item.name,
    sku: row.item.sku,
    batchNo: row.item.batchNo,
    seriesNo: row.item.seriesNo,
    quantity: Math.abs(row.delta),
    createdAt: row.createdAt.toISOString(),
    note: row.note,
  }));
}

export async function listPurchaseOrders() {
  const rows = await prisma.purchaseOrder.findMany({
    include: {
      branch: { select: { code: true, name: true } },
      lines: { include: { item: { select: { sku: true, name: true, unit: true } } } },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    status: row.status,
    supplierName: row.supplierName,
    branchCode: row.branch.code,
    totalSen: row.totalSen,
    notes: row.notes,
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    receivedAt: row.receivedAt ? row.receivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    lines: row.lines.map((l) => ({
      id: l.id,
      itemId: l.itemId,
      sku: l.item.sku,
      name: l.item.name,
      unit: l.item.unit,
      quantity: l.quantity,
      unitCostSen: l.unitCostSen,
    })),
  }));
}

export async function createPurchaseOrder(user: SessionUser, input: PurchaseOrderInput) {
  assertManager(user);
  const branch = await branchByCode(input.branchCode);
  const items = await prisma.inventoryItem.findMany({
    where: { id: { in: input.lines.map((l) => l.itemId) } },
    select: { id: true },
  });
  if (items.length !== new Set(input.lines.map((l) => l.itemId)).size) {
    throw validationFailed([{ path: 'lines', message: 'Some inventory items were not found' }]);
  }
  const totalSen = input.lines.reduce((sum, l) => sum + l.quantity * l.unitCostSen, 0);
  const year = new Date().getFullYear();
  const count = await prisma.purchaseOrder.count({
    where: { createdAt: { gte: new Date(Date.UTC(year, 0, 1)) } },
  });
  const code = `PO-${year}-${String(count + 1).padStart(3, '0')}`;
  const order = await prisma.purchaseOrder.create({
    data: {
      code,
      status: 'DRAFT',
      supplierName: input.supplierName,
      branchId: branch.id,
      totalSen,
      notes: input.notes ?? null,
      createdById: user.employeeId,
      lines: {
        create: input.lines.map((l) => ({
          itemId: l.itemId,
          quantity: l.quantity,
          unitCostSen: l.unitCostSen,
        })),
      },
    },
    include: { branch: { select: { code: true } }, lines: true },
  });
  await recordAudit({
    actor: user,
    action: 'PO_CREATED',
    entityType: 'PurchaseOrder',
    entityId: order.id,
    metadata: { code, totalSen },
  });
  return { id: order.id, code: order.code, status: order.status, totalSen: order.totalSen };
}

export async function approvePurchaseOrder(user: SessionUser, orderId: string) {
  if (!ADMIN_APPROVE_ROLES.includes(user.role)) {
    throw forbidden('Only admin, the owner or a producer can approve a PO');
  }
  const order = await prisma.purchaseOrder.findUnique({ where: { id: orderId } });
  if (!order) throw notFound('Purchase order not found');
  if (order.status !== 'DRAFT') throw conflict('Only draft purchase orders can be approved');
  const updated = await prisma.purchaseOrder.update({
    where: { id: orderId },
    data: { status: 'APPROVED', approvedById: user.employeeId, approvedAt: new Date() },
  });
  await recordAudit({
    actor: user,
    action: 'PO_APPROVED',
    entityType: 'PurchaseOrder',
    entityId: orderId,
    metadata: { code: order.code },
  });
  return { id: updated.id, code: updated.code, status: updated.status };
}

export async function receivePurchaseOrder(user: SessionUser, orderId: string) {
  assertManager(user);
  const order = await prisma.purchaseOrder.findUnique({
    where: { id: orderId },
    include: { lines: true },
  });
  if (!order) throw notFound('Purchase order not found');
  if (order.status !== 'APPROVED') throw conflict('The purchase order must be approved before it can be received');

  await prisma.$transaction(async (tx) => {
    for (const line of order.lines) {
      const level = await tx.stockLevel.findUnique({
        where: { itemId_branchId: { itemId: line.itemId, branchId: order.branchId } },
      });
      const next = (level?.quantity ?? 0) + line.quantity;
      await tx.stockLevel.upsert({
        where: { itemId_branchId: { itemId: line.itemId, branchId: order.branchId } },
        update: { quantity: next },
        create: { itemId: line.itemId, branchId: order.branchId, quantity: next },
      });
      await tx.stockMovement.create({
        data: {
          itemId: line.itemId,
          branchId: order.branchId,
          delta: line.quantity,
          reason: 'RECEIVE',
          note: `PO ${order.code}`,
          actorId: user.employeeId,
        },
      });
    }
    await tx.purchaseOrder.update({
      where: { id: order.id },
      data: { status: 'RECEIVED', receivedAt: new Date() },
    });
  });

  await recordAudit({
    actor: user,
    action: 'PO_RECEIVED',
    entityType: 'PurchaseOrder',
    entityId: orderId,
    metadata: { code: order.code },
  });
  return { id: order.id, code: order.code, status: 'RECEIVED' };
}

export async function updateInventoryItem(
  user: SessionUser,
  itemId: string,
  input: InventoryItemUpdateInput,
) {
  assertManager(user);
  const existing = await prisma.inventoryItem.findUnique({ where: { id: itemId } });
  if (!existing) throw notFound('Inventory item not found');
  if (input.sku && input.sku !== existing.sku) {
    const clash = await prisma.inventoryItem.findUnique({ where: { sku: input.sku } });
    if (clash) throw conflict('This SKU already exists');
  }
  const updated = await prisma.inventoryItem.update({ where: { id: itemId }, data: input });
  await recordAudit({
    actor: user,
    action: 'INVENTORY_ITEM_UPDATED',
    entityType: 'InventoryItem',
    entityId: itemId,
  });
  return updated;
}

export async function deleteInventoryItem(user: SessionUser, itemId: string) {
  assertManager(user);
  const existing = await prisma.inventoryItem.findUnique({
    where: { id: itemId },
    include: { levels: true, _count: { select: { movements: true } } },
  });
  if (!existing) throw notFound('Inventory item not found');
  const live = existing.levels.reduce((n, l) => n + l.quantity, 0);
  const openJobUse = await prisma.stockMovement.count({
    where: { itemId, delta: { lt: 0 }, reversedAt: null },
  });
  if (openJobUse > 0) throw conflict('This item is still used on active jobs; undo those scans first');
  const poLines = await prisma.purchaseOrderLine.count({ where: { itemId } });
  if (poLines > 0) throw conflict('This item is on a purchase order; remove it from the PO first');
  if (live > 0 || existing._count.movements > 0) {
    // Keep the audit trail: archive instead of a hard delete when stock history exists.
    const archived = await prisma.inventoryItem.update({
      where: { id: itemId },
      data: { name: existing.name.startsWith('[Archived] ') ? existing.name : '[Archived] ' + existing.name, minLevel: 0 },
    });
    await prisma.stockLevel.updateMany({ where: { itemId }, data: { quantity: 0 } });
    await recordAudit({
      actor: user,
      action: 'INVENTORY_ITEM_ARCHIVED',
      entityType: 'InventoryItem',
      entityId: itemId,
      metadata: { sku: existing.sku },
    });
    return { ok: true, id: itemId, archived: true, item: archived };
  }
  await prisma.inventoryItem.delete({ where: { id: itemId } });
  await recordAudit({
    actor: user,
    action: 'INVENTORY_ITEM_DELETED',
    entityType: 'InventoryItem',
    entityId: itemId,
    metadata: { sku: existing.sku },
  });
  return { ok: true, id: itemId, archived: false };
}

export interface StockImportRow {
  sku?: string;
  name?: string;
  unit?: string;
  minLevel?: number;
  costSen?: number;
  location?: string;
  details?: string;
  batchNo?: string;
  seriesNo?: string;
  stockDate?: string;
  supplierName?: string;
  serviceName?: string;
  vehiclePlate?: string;
  partPosition?: string;
  opening?: Record<string, number>;
  imageData?: string | null;
}

/**
 * Bulk stock import for admin (CSV/Excel or API). Each row is validated and
 * applied on its own, so one bad row never blocks the rest. Existing SKUs are
 * updated (name, cost, location, photo, opening quantities are added as a
 * RECEIVE movement); new SKUs are created. Returns a per-row result list.
 */
export async function importInventoryItems(
  user: SessionUser,
  rows: StockImportRow[],
) {
  assertManager(user);
  if (rows.length > 500) throw validationFailed([{ path: 'rows', message: 'Import at most 500 rows at a time' }]);
  const branches = await prisma.branch.findMany({ select: { id: true, code: true } });
  const results: Array<{ row: number; sku: string; ok: boolean; action: string; error?: string }> = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const sku = (row.sku ?? '').trim();
    try {
      if (sku.length < 2) throw new Error('SKU is required (min 2 characters)');
      if (!row.name || row.name.trim().length < 2) throw new Error('Name is required');
      const existing = await prisma.inventoryItem.findUnique({ where: { sku } });
      if (existing) {
        await prisma.inventoryItem.update({
          where: { id: existing.id },
          data: {
            name: row.name.trim(),
            ...(row.unit ? { unit: row.unit.trim() } : {}),
            ...(row.minLevel !== undefined ? { minLevel: Math.max(0, Math.round(row.minLevel)) } : {}),
            ...(row.costSen !== undefined ? { costSen: Math.max(0, Math.round(row.costSen)) } : {}),
            ...(row.location !== undefined ? { location: row.location.trim() || null } : {}),
            ...(row.details !== undefined ? { details: row.details.trim() || null } : {}),
            ...(row.batchNo !== undefined ? { batchNo: row.batchNo.trim() || null } : {}),
            ...(row.seriesNo !== undefined ? { seriesNo: row.seriesNo.trim() || null } : {}),
            ...(row.stockDate !== undefined ? { stockDate: row.stockDate.trim() || null } : {}),
            ...(row.supplierName !== undefined ? { supplierName: row.supplierName.trim() || null } : {}),
            ...(row.serviceName !== undefined ? { serviceName: row.serviceName.trim() || null } : {}),
            ...(row.vehiclePlate !== undefined ? { vehiclePlate: row.vehiclePlate.trim() || null } : {}),
            ...(row.partPosition !== undefined ? { partPosition: row.partPosition.trim() || null } : {}),
            ...(row.imageData ? { imageData: row.imageData } : {}),
          },
        });
        // Opening quantities on an existing SKU are added as a RECEIVE movement
        // so the stock history stays truthful.
        if (row.opening) {
          for (const [code, qty] of Object.entries(row.opening)) {
            const branch = branches.find((b) => b.code === code);
            const n = Math.round(qty ?? 0);
            if (!branch || !n) continue;
            await prisma.stockLevel.upsert({
              where: { itemId_branchId: { itemId: existing.id, branchId: branch.id } },
              update: { quantity: { increment: n } },
              create: { itemId: existing.id, branchId: branch.id, quantity: n },
            });
            await prisma.stockMovement.create({
              data: {
                itemId: existing.id,
                branchId: branch.id,
                delta: n,
                reason: 'RECEIVE',
                note: 'Import',
                actorId: user.employeeId,
              },
            });
          }
        }
        results.push({ row: i + 1, sku, ok: true, action: 'updated' });
      } else {
        await createInventoryItem(user, {
          sku,
          name: row.name.trim(),
          unit: row.unit?.trim() || 'set',
          minLevel: Math.max(0, Math.round(row.minLevel ?? 0)),
          opening: row.opening,
          imageData: row.imageData ?? undefined,
          batchNo: row.batchNo?.trim() || undefined,
          seriesNo: row.seriesNo?.trim() || undefined,
          stockDate: row.stockDate?.trim() || undefined,
          priceSen: 0,
          vehiclePlate: row.vehiclePlate?.trim() || undefined,
          partPosition: row.partPosition?.trim() || undefined,
          supplierName: row.supplierName?.trim() || undefined,
          serviceName: row.serviceName?.trim() || undefined,
          costSen: row.costSen !== undefined ? Math.max(0, Math.round(row.costSen)) : undefined,
          location: row.location?.trim() || undefined,
          details: row.details?.trim() || undefined,
        });
        results.push({ row: i + 1, sku, ok: true, action: 'created' });
      }
    } catch (error) {
      results.push({
        row: i + 1,
        sku,
        ok: false,
        action: 'skipped',
        error: error instanceof Error ? error.message : 'Row failed',
      });
    }
  }
  const created = results.filter((r) => r.ok && r.action === 'created').length;
  const updated = results.filter((r) => r.ok && r.action === 'updated').length;
  const failed = results.filter((r) => !r.ok).length;
  await recordAudit({
    actor: user,
    action: 'INVENTORY_IMPORTED',
    entityType: 'InventoryItem',
    metadata: { total: rows.length, created, updated, failed },
  });
  return { total: rows.length, created, updated, failed, results };
}
